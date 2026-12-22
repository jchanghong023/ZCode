// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { TID_TASK_SETTINGS_BUTTON } from "@zcode/shared/test-ids";
import type { WebBroadcastService } from "@zcode/services";
import { AIReqShell } from "@/aireq/shell/AIReqShell.js";
import { createZCodeStore } from "@/store/index.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  flush,
  initEmployee,
  makeRequirement,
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

function broadcast(): WebBroadcastService {
  return {
    onMessage: () => ({ dispose: () => {} }),
    send: vi.fn(async () => {}),
  } satisfies WebBroadcastService;
}

function shellSource(admin = true) {
  return makeSource(
    makeView({
      roleAdministrator: admin,
      employeeNumber: "12345678",
      employeeName: { zh: "张三", en: "Zhang San" },
      projects: [{ id: "project-a", name: "项目A开发", revision: 0, defaultBranch: "main" }],
      releases: [
        {
          id: "release-1",
          projectId: "project-a",
          title: "发布一",
          createdAt: "2026-11-01T00:00:00Z",
          requirementCount: 1,
          completedRequirementCount: 0,
          confirmedRequirementCount: 0,
        },
      ],
      requirements: [makeRequirement({ createdAt: new Date().toISOString() })],
      projectRoleMembers: [
        { projectId: "project-a", employeeId: "s12345678", role: "development" },
      ],
    }),
  );
}

function mountShell(source: FakeSource) {
  const onLogout = vi.fn();
  const store = createZCodeStore(broadcast());
  const rendered = mount(
    source,
    <AIReqShell
      onLogout={onLogout}
      freeDiscussion={(active, key) => (
        <div data-testid="free-discussion-slot">
          自由讨论区 active={String(active)} key={key}
        </div>
      )}
    />,
    { store },
  );
  return { ...rendered, onLogout };
}

describe("AIReqShell 工作台组合", () => {
  it("默认进入项目总览，顶栏导航与跳过链接可用", async () => {
    const { container, box } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
    expect(container.querySelector("nav[aria-label='AIReq 工作台导航']")).not.toBeNull();
    expect(container.textContent).toContain("近期版本");
    const skip = [...container.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("跳到主内容"),
    )!;
    click(skip);
    await flush();
    expect(document.activeElement?.id).toBe("aireq-main");
  });

  it("经权限菜单进入项目角色与系统白名单页，再返回项目总览", async () => {
    const { container, box } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    openWithKeyboard(buttonByText(container, "权限管理"));
    await flush();
    pickItem(menuItemByText(document.body, "项目角色"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("roles");
    expect(container.textContent).toContain("我的项目角色：管理员（拥有开发与测试权限）");

    openWithKeyboard(buttonByText(container, "权限管理"));
    await flush();
    pickItem(menuItemByText(document.body, "系统白名单"));
    await flush();
    await flush();
    expect(box.current!.mainView).toBe("allowlist");
    expect(container.textContent).toContain("系统白名单");

    click(buttonByText(container, "项目总览"));
    await flush();
    expect(box.current!.mainView).toBe("projectProgress");
    expect(container.textContent).toContain("近期版本");
  });

  it("自由讨论分区渲染宿主内容并在离开后隐藏", async () => {
    const { container, box } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    // host content not mounted before first free-discussion entry (key 0)
    expect(container.querySelector("[data-testid='free-discussion-slot']")).toBeNull();
    click(buttonByText(container, "自由讨论"));
    await flush();
    const slot = container.querySelector<HTMLElement>("[data-testid='free-discussion-slot']")!;
    expect(slot).not.toBeNull();
    expect(slot.textContent).toContain("active=true");
    expect(box.current!.mainView).toBe("freeDiscussion");
    click(buttonByText(container, "项目总览"));
    await flush();
    const wrapper = slot.parentElement!;
    expect(wrapper.hidden).toBe(true);
  });

  it("帮助按钮打开业务流程帮助，知道了后关闭", async () => {
    const { container } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    click(container.querySelector("[data-testid='aireq-workflow-help-open']")!);
    await flush();
    const dialog = document.body.querySelector<HTMLElement>("[role='dialog']")!;
    expect(dialog.textContent).toContain("业务流程帮助");
    expect(dialog.textContent).toContain("黄区澄清需求");
    expect(dialog.textContent).toContain("将需求交接到红区");
    click(buttonByText(dialog, "我知道了"));
    await flush();
    expect(document.body.querySelector("[data-testid='aireq-workflow-help']")).toBeNull();
  });

  it("设置按钮打开设置覆盖层，工作台被隐藏", async () => {
    const { container, box } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    click(container.querySelector(`[data-testid='${TID_TASK_SETTINGS_BUTTON}']`)!);
    await flush();
    await flush();
    expect(box.current!.settingsOpen).toBe(true);
    const nav = container.querySelector("#aireq-navigation")!;
    const workbench = nav.parentElement!;
    expect(workbench.getAttribute("aria-hidden")).toBe("true");
  });

  it("账户菜单切换账号触发宿主退出回调", async () => {
    const { container, onLogout } = mountShell(shellSource());
    await flush();
    await flush();
    await flush();
    openWithKeyboard(buttonByLabel(container, "工号与界面菜单，张三 12345678"));
    await flush();
    pickItem(menuItemByText(document.body, "切换账号"));
    await flush();
    await flush();
    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});
