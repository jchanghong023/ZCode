// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "bun:test";
import { createWebPlatform } from "../../../packages/web/src/platform/index.js";
import type {
  AIReqApplicationProps,
  AIReqDataSource,
} from "../../../packages/ui/src/aireq/contract.js";
import { AIReqApplication } from "../../../packages/ui/src/aireq/shell/AIReqApplication.js";
import { createRemoteAIReqDataSource } from "../../../packages/ui/src/aireq/shell/remote-data-source.js";
import { makeServices } from "../ui-hooks/harness.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  buttonByText,
  click,
  deferred,
  flush,
  makeSource,
  makeView,
  menuItemByText,
  openWithKeyboard,
  pickItem,
} from "../ui-projects/helpers.js";
import { initProjectFlow } from "../ui-project-flows/fixtures.js";

vi.mock("../../../packages/ui/src/aireq/shell/remote-data-source.js", () => ({
  createRemoteAIReqDataSource: vi.fn(),
}));
const bind = vi.mocked(createRemoteAIReqDataSource);

beforeEach(() => {
  initProjectFlow();
  bind.mockReset();
});

function services(): AIReqApplicationProps["services"] {
  return makeServices({
    broadcastService: {
      onMessage: () => ({ dispose: () => {} }),
      send: async () => {},
    },
  });
}

function props(overrides: Partial<AIReqApplicationProps> = {}): AIReqApplicationProps {
  return {
    services: services(),
    platform: createWebPlatform(),
    clientId: "test-browser",
    connected: true,
    operator: { employeeNumber: "s12345678", leave: vi.fn() },
    ...overrides,
  };
}

it("工作区连接失败后可以用原账号重试；切换账号后以新身份打开工作区", async () => {
  const first = props();
  const firstSource = makeSource(makeView({ roleAdministrator: true }));
  const secondSource = makeSource();
  bind
    .mockRejectedValueOnce(new Error("internal workspace endpoint"))
    .mockResolvedValueOnce(firstSource)
    .mockResolvedValueOnce(secondSource);
  const { container, rerender } = render(<AIReqApplication key="first" {...first} />);
  expect(container.querySelector("[role='status']")?.textContent).toBe("正在读取需求工作台…");
  await flush();
  const alert = container.querySelector("[role='alert']")!;
  expect(alert.textContent).toContain("暂时无法加载工作区，请重试。");
  expect(alert.textContent).not.toContain("internal workspace endpoint");
  expect(container.querySelector("nav")).toBeNull();

  click(buttonByText(alert, "重试"));
  await flush();
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(bind).toHaveBeenNthCalledWith(2, first.services, {
    clientId: first.clientId,
    employeeId: "s12345678",
  });
  openWithKeyboard(buttonByLabel(container, "工号与界面菜单，12345678"));
  await flush();
  pickItem(menuItemByText(document.body, "切换账号"));
  expect(first.operator.leave).toHaveBeenCalledTimes(1);

  const second = props({ operator: { employeeNumber: "a87654321", leave: vi.fn() } });
  rerender(<AIReqApplication key="second" {...second} />);
  await flush();
  expect(firstSource.dispose).toHaveBeenCalledTimes(1);
  expect(bind).toHaveBeenNthCalledWith(3, second.services, {
    clientId: second.clientId,
    employeeId: "a87654321",
  });
  expect(buttonByLabel(container, "工号与界面菜单，87654321").disabled).toBe(false);
  expect(container.querySelector("button[aria-label*='12345678']")).toBeNull();
});

it("更换服务时迟到的旧连接被释放，迟到的失败不会覆盖已恢复的工作区", async () => {
  const first = props();
  const oldBinding = deferred<AIReqDataSource>();
  const supersededBinding = deferred<AIReqDataSource>();
  const stale = makeSource(makeView({ roleAdministrator: true }));
  const active = makeSource(makeView({ projects: [] }));
  bind
    .mockReturnValueOnce(oldBinding.promise)
    .mockReturnValueOnce(supersededBinding.promise)
    .mockResolvedValueOnce(active);
  const { container, rerender, unmount } = render(<AIReqApplication {...first} />);
  rerender(<AIReqApplication {...first} services={services()} />);
  const currentServices = services();
  rerender(<AIReqApplication {...first} services={currentServices} />);
  await flush();
  expect(buttonByLabel(container, "工号与界面菜单，12345678").disabled).toBe(false);
  expect(container.querySelector("[role='alert']")).toBeNull();

  oldBinding.resolve(stale);
  supersededBinding.reject(new Error("obsolete connection failed"));
  await flush();
  expect(stale.dispose).toHaveBeenCalledTimes(1);
  expect(stale.readWorkflow).not.toHaveBeenCalled();
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(buttonByText(container.querySelector("nav")!, "需求共创").disabled).toBe(true);
  expect(active.dispose).not.toHaveBeenCalled();
  unmount();
  expect(active.dispose).toHaveBeenCalledTimes(1);
});
