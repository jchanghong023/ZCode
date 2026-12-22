// @vitest-environment jsdom
import "../ui-editor/env.js";
import { act, type ComponentProps } from "react";
import { Emitter } from "@zcode/rpc";
import type { IServiceAccessor, WebProjectTree } from "@zcode/services";
import { expect, it, onTestFinished, vi } from "bun:test";
import {
  LexicalChatInput,
  type LexicalChatInputHandle,
} from "../../../packages/ui/src/LexicalChatInput.js";
import type { WebBroadcastMessage } from "../../../packages/services/src/broadcast/broadcast.js";
import { render } from "../support/render.js";
import {
  EditorProviders,
  FILE_PREFILL,
  WORKSPACE,
  flushAsync,
  focusEditor,
  keyDown,
  makeEditorServices,
  mentionChips,
  panelOptions,
  typeText,
} from "../ui-editor/harness.js";

function openEditor(
  overrides: Partial<IServiceAccessor>,
  props: Partial<ComponentProps<typeof LexicalChatInput>> = {},
) {
  const services = { ...makeEditorServices(), ...overrides };
  const panel = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => panel.remove());
  const apiRef: { current: LexicalChatInputHandle | null } = { current: null };
  const ui = render(
    <EditorProviders services={services}>
      <LexicalChatInput
        workspacePath={WORKSPACE}
        taskId={null}
        inputLabel="Draft"
        onSubmit={() => undefined}
        editorApiRef={apiRef}
        triggerPanelContainer={panel}
        {...props}
      />
    </EditorProviders>,
  );
  const root = focusEditor(ui.container);
  return { ...ui, root, panel, apiRef };
}

function projectBroadcast() {
  const bus = new Emitter<WebBroadcastMessage>();
  onTestFinished(() => bus.dispose());
  return {
    service: { onMessage: bus.event, send: async (event: WebBroadcastMessage) => bus.fire(event) },
    refresh: () => act(() => bus.fire({ channel: "state:projects", payload: null })),
  };
}

function optionIds(panel: HTMLElement) {
  return panelOptions(panel).map((row) => row.dataset.optionId);
}

it("recovers file completions after a project update and discards superseded directory resolutions", async () => {
  const bus = projectBroadcast();
  const base = makeEditorServices();
  const obsoleteScope = Promise.withResolvers<{ projectId: string | null }>();
  const latestScope = Promise.withResolvers<{ projectId: string | null }>();
  const resolveSessionDirectories = vi
    .fn<NonNullable<IServiceAccessor["projectService"]>["resolveSessionDirectories"]>()
    .mockRejectedValueOnce("Session directory is unavailable")
    .mockReturnValueOnce(obsoleteScope.promise)
    .mockReturnValue(latestScope.promise);
  const searchWorkspaceFiles = vi.fn<
    NonNullable<IServiceAccessor["fileService"]>["searchWorkspaceFiles"]
  >(async ({ query }) =>
    FILE_PREFILL.value.toLowerCase().includes(query.toLowerCase())
      ? [
          { path: FILE_PREFILL.data.path, relativePath: FILE_PREFILL.value },
          { path: FILE_PREFILL.data.path, relativePath: "stale-alias.tsx" },
        ]
      : [],
  );
  const ui = openEditor(
    {
      broadcastService: bus.service,
      projectService: {
        readTree: async () => ({ projects: [], tasks: [] }),
        resolveSessionDirectories,
      },
      fileService: { ...base.fileService, searchWorkspaceFiles },
    },
    { taskId: "sess_active", workspaceIdentity: "worktree:primary" },
  );
  await typeText(ui.container, "@But");
  const errorSelector = '[data-section-id="files"][data-status="error"]';
  expect(ui.panel.querySelector(errorSelector)?.textContent).toBe(
    "Session directory is unavailable",
  );
  expect(searchWorkspaceFiles).not.toHaveBeenCalled();

  bus.refresh();
  await typeText(ui.container, "t");
  expect(ui.panel.querySelector('[data-section-id="files"][aria-busy="true"]')).not.toBeNull();
  await act(async () => {
    obsoleteScope.resolve({ projectId: "work" });
  });
  expect(searchWorkspaceFiles).not.toHaveBeenCalled();
  await act(async () => {
    latestScope.resolve({ projectId: "work" });
  });
  expect(ui.panel.querySelector(errorSelector)).toBeNull();
  expect(resolveSessionDirectories).toHaveBeenLastCalledWith({
    taskId: "sess_active",
    workspacePath: WORKSPACE,
    workspaceIdentity: "worktree:primary",
  });
  expect(searchWorkspaceFiles).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ rootPath: WORKSPACE, query: "Butt" }),
  );
  expect(optionIds(ui.panel)).toEqual([FILE_PREFILL.id]);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe(`${FILE_PREFILL.markdown} `);
});

it("keeps the newest session projection after project broadcasts and sorts equally updated sessions by creation then title", async () => {
  const bus = projectBroadcast();
  const original = Promise.withResolvers<WebProjectTree>();
  const superseded = Promise.withResolvers<WebProjectTree>();
  const next: WebProjectTree = {
    projects: [{ id: "work", name: "Release room" }],
    tasks: [
      {
        projectId: "work",
        taskId: "sess_old",
        title: "Follow-up",
        workspacePath: WORKSPACE,
        createdAt: 1,
        updatedAt: 10,
      },
      {
        projectId: "work",
        taskId: "sess_z",
        title: "Verification",
        workspacePath: WORKSPACE,
        createdAt: 3,
        updatedAt: 10,
      },
      {
        projectId: "work",
        taskId: "sess_z",
        title: "Old title",
        workspacePath: WORKSPACE,
        createdAt: 3,
        updatedAt: 8,
      },
      {
        projectId: "work",
        taskId: "sess_a",
        title: "Build",
        workspacePath: WORKSPACE,
        createdAt: 3,
        updatedAt: 10,
      },
    ],
  };
  const readTree = vi
    .fn<() => Promise<WebProjectTree>>()
    .mockReturnValueOnce(original.promise)
    .mockReturnValueOnce(superseded.promise)
    .mockResolvedValue(next);
  const ui = openEditor({
    broadcastService: bus.service,
    projectService: { resolveSessionDirectories: async () => ({ projectId: "work" }), readTree },
  });
  await typeText(ui.container, "#");
  expect(ui.panel.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
  bus.refresh();
  bus.refresh();
  await flushAsync(3);
  expect(ui.panel.textContent).toContain("Release room");
  expect(optionIds(ui.panel)).toEqual(["session:sess_a", "session:sess_z", "session:sess_old"]);

  await act(async () => {
    superseded.reject(new Error("Project lookup from the previous generation failed"));
    original.resolve({ projects: [], tasks: [] });
  });
  expect(ui.panel.querySelector('[data-status="error"]')).toBeNull();
  expect(optionIds(ui.panel)).toEqual(["session:sess_a", "session:sess_z", "session:sess_old"]);
  keyDown(ui.container, { key: "ArrowDown" });
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(ui.apiRef.current?.getMarkdown()).toBe("[#Verification](#sess_z) ");
});

it("shows unavailable project context without blocking ordinary draft submission", async () => {
  const onSubmit = vi.fn();
  const ui = openEditor({ projectService: undefined }, { taskId: "sess_active", onSubmit });
  await typeText(ui.container, "@notes");
  await flushAsync(3);
  expect(
    ui.panel.querySelector('[data-section-id="files"][data-status="error"]')?.textContent,
  ).toBe("project.service-unavailable");
  expect(
    ui.panel.querySelector('[data-section-id="sessions"][data-status="error"]')?.textContent,
  ).toBe("project.service-unavailable");
  expect(optionIds(ui.panel)).toEqual([]);
  keyDown(ui.container, { key: "Enter" });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("@notes");
});

it("uses the session's skill catalog and inserts the workspace winner instead of a same-name plugin or user copy", async () => {
  const base = makeEditorServices();
  const getSkillReferenceCatalog = vi.fn<
    IServiceAccessor["zcodeAgentService"]["getSkillReferenceCatalog"]
  >(async () => ({
    skills: [
      {
        id: "scattered",
        name: "auto-updated",
        description: "",
        path: "/user/auto-updated/SKILL.md",
        scope: "user",
      },
      {
        id: "substring",
        name: "night-audit",
        description: "",
        path: "/user/night-audit/SKILL.md",
        scope: "user",
      },
      {
        id: "personal",
        name: "Audit",
        description: "Personal copy",
        path: "/user/audit/SKILL.md",
        scope: "user",
      },
      {
        id: "workspace",
        name: "audit",
        description: "",
        path: `${WORKSPACE}/.skills/audit/SKILL.md`,
        scope: "workspace",
      },
      {
        id: "plugin",
        name: "AUDIT",
        description: "Plugin copy",
        path: "/plugin/audit/SKILL.md",
        scope: "plugin",
      },
    ],
  }));
  const ui = openEditor(
    { zcodeAgentService: { ...base.zcodeAgentService, getSkillReferenceCatalog } },
    {
      taskId: "sess_viewed",
      skillCatalogSessionId: "sess_prewarmed",
      workspaceIdentity: "worktree:primary",
    },
  );
  await typeText(ui.container, "$aud");
  await flushAsync(3);
  expect(getSkillReferenceCatalog).toHaveBeenCalledExactlyOnceWith({
    workspacePath: WORKSPACE,
    workspaceIdentity: "worktree:primary",
    sessionId: "sess_prewarmed",
  });
  expect(optionIds(ui.panel)).toEqual(["skill:workspace", "skill:substring", "skill:scattered"]);
  expect(ui.panel.textContent).not.toMatch(/Personal copy|Plugin copy/);
  keyDown(ui.container, { key: "Tab" });
  await flushAsync(3);
  expect(mentionChips(ui.container)[0]?.dataset.mentionCategory).toBe("skills");
  expect(ui.apiRef.current?.getMarkdown()).toBe(`[$audit](${WORKSPACE}/.skills/audit/SKILL.md) `);
});
