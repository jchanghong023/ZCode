// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import type { AIReqAction } from "../../../packages/services/src/aireq/index.js";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { deferred, flush, makeSource, makeView, mount } from "../ui-projects/helpers.js";
import { initProjectFlow } from "../ui-project-flows/fixtures.js";

beforeEach(initProjectFlow);

function ActionFeedback() {
  const { error, view } = useAIReq()!;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <ul aria-label="项目">
        {view?.projects.map((project) => (
          <li key={project.id}>{project.name}</li>
        ))}
      </ul>
    </>
  );
}

it("旧错误发起的重读和更新通知都不能清掉后来一次授权失败", async () => {
  const view = makeView();
  const source = makeSource(view);
  const listeners = new Set<() => void>();
  vi.mocked(source.subscribeWorkflow).mockImplementation((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  const { box, container } = mount(source, <ActionFeedback />);
  await flush();
  const action: AIReqAction = {
    type: "addProjectRoleMember",
    projectId: "project-a",
    role: "testing",
    employeeId: "s11111111",
  };
  const failed = {
    type: action.type,
    status: "failed" as const,
    startedAt: "2026-12-01T08:00:00Z",
    revision: view.revision,
  };
  vi.mocked(source.command)
    .mockResolvedValueOnce({
      projectId: "project-a",
      receipt: { ...failed, operationId: "first-grant" },
    })
    .mockResolvedValueOnce({
      projectId: "project-a",
      receipt: {
        ...failed,
        operationId: "second-grant",
        error: "你已失去此项目的授权权限。",
      },
    });
  await act(async () => {
    await box.current!.command(action);
  });
  expect(container.querySelector("[role='alert']")?.textContent).toBe("操作失败。");

  const explicitRead = deferred<typeof view>();
  vi.mocked(source.readWorkflow).mockReturnValueOnce(explicitRead.promise);
  let refresh: Promise<void> | undefined;
  act(() => {
    refresh = box.current!.refresh();
  });
  await act(async () => {
    await box.current!.command(action);
  });
  const nextView = {
    ...view,
    revision: 3,
    projects: view.projects.map((project) => ({ ...project, name: "更新后的项目" })),
  };
  vi.mocked(source.readWorkflow).mockResolvedValueOnce(nextView);
  act(() => {
    for (const listener of listeners) listener();
  });
  await flush();
  expect(container.querySelector("ul")?.textContent).toBe("更新后的项目");
  expect(container.querySelector("[role='alert']")?.textContent).toBe("你已失去此项目的授权权限。");

  explicitRead.reject(new Error("stale refresh transport detail"));
  await act(async () => {
    await refresh;
  });
  expect(container.querySelector("[role='alert']")?.textContent).toBe("你已失去此项目的授权权限。");
  vi.mocked(source.readWorkflow).mockResolvedValueOnce(nextView);
  await act(async () => {
    await box.current!.refresh();
  });
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(container.querySelector("ul")?.textContent).toBe("更新后的项目");
});
