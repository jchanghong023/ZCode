import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type {
  AIReqDataSource,
  AIReqRequirementGroup,
  AIReqWorkflowView,
} from "../../../packages/services/src/aireq/index.js";

export function makeRequirement(
  overrides: Partial<AIReqRequirementGroup> = {},
): AIReqRequirementGroup {
  return {
    id: "IR001",
    projectId: "project-a",
    releaseId: "release-1",
    title: "导出记录",
    originalText: "导出完整记录。",
    submittedBy: "s00000001",
    documentPath: "docs/areq/IR001/requirements.md",
    createdAt: "2026-11-12T00:00:00Z",
    revision: 1,
    srIds: [],
    sessions: [],
    documentHistory: [],
    documentReviews: [],
    ...overrides,
  };
}

export function makeView(overrides: Partial<AIReqWorkflowView> = {}): AIReqWorkflowView {
  return {
    projectRoleMembers: [],
    projects: [{ id: "project-a", name: "项目A", revision: 0, defaultBranch: "main" }],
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
    revision: 1,
    requirements: [makeRequirement()],
    srs: [],
    materials: [],
    ...overrides,
  };
}

export type FakeSource = AIReqDataSource;

export function makeSource(view: AIReqWorkflowView = makeView()): FakeSource {
  const source = {
    readSystemAllowlist: vi.fn(async () => ({ revision: 0, members: [] })),
    importSystemAllowlist: vi.fn(async () => ({ revision: 1, members: [] })),
    exportSystemAllowlist: vi.fn(async () => new Uint8Array()),
    importProjectRoleMembers: vi.fn(async () => ({ added: 0, skipped: 0 })),
    searchDirectoryPeople: vi.fn(async () => []),
    clientId: "test-client",
    capabilities: {
      canSendToRedZone: true,
      canAccessCloudComments: true,
      canEditCloudRequirements: true,
      canDeleteCloudRequirements: true,
      canConfigureProjectRepository: true,
      workflowCommands: [],
    },
    readWorkflow: vi.fn(async () => view),
    listRecentDiscussions: vi.fn(async () => []),
    refreshProjects: vi.fn(async () => view),
    readRequirementDetails: vi.fn(async () => ({
      description: "",
      fields: [],
      operationHistory: [],
    })),
    createRequirement: vi.fn(async () => ({ status: "pending" as const, irId: "IR001" })),
    deleteRequirement: vi.fn(async () => ({ status: "pending" as const, irId: "IR001" })),
    readRequirementEditFields: vi.fn(async () => []),
    editRequirementField: vi.fn(async () => ({
      status: "confirmed" as const,
      target: { projectId: "project-a", irId: "IR001" },
      detail: { description: "", fields: [], operationHistory: [] },
    })),
    readRequirementImage: vi.fn(
      async () => ["image/png", "png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])] as const,
    ),
    readRequirementComments: vi.fn(async () => []),
    addRequirementComment: vi.fn(async () => ({ id: "1", body: "" })),
    addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    deleteRequirementComment: vi.fn(async () => null),
    syncRequirementList: vi.fn(async () => ({
      status: "confirmed" as const,
      sequence: 1,
      projectCount: 1,
      count: 0,
      documentCount: 0,
    })),
    readHandoffStatus: vi.fn(async () => ({ zone: "yellow" as const, status: "idle" as const })),
    acknowledgeBasis: vi.fn(async () => { throw new Error("No pending basis in this fixture."); }),
    readTeamModels: vi.fn(async () => ({ revision: "0", roles: [], models: [], providers: [] })),
    updateTeamModels: vi.fn(async () => { throw new Error("No models in this fixture."); }),
    readProposalTablePreferences: vi.fn(async () => null),
    saveProposalTablePreferences: vi.fn(async (prefs: unknown) => prefs),
    validateDocumentVersion: vi.fn(async () => ({
      scope: "requirements" as const,
      files: [],
      snapshot: "",
      fileCount: 0,
      issues: [],
    })),
    restoreDocument: vi.fn(async () => undefined),
    subscribeWorkflow: vi.fn(() => () => undefined),
    command: vi.fn(async () => ({
      projectId: "project-a",
      receipt: {
        id: "r1",
        type: "confirm",
        status: "completed" as const,
        startedAt: "",
        revision: 1,
      },
    })),
    resolveSession: vi.fn(() => undefined),
    retryMaterial: vi.fn(async () => true),
    retrySession: vi.fn(async () => undefined),
    clearDiscussionHistory: vi.fn(async () => undefined),
    resolveWorkspace: vi.fn(() => ({ identity: "test", kind: "unavailable" as const })),
    dispose: vi.fn(async () => undefined),
  };
  return source as unknown as FakeSource;
}

/** Minimal hook renderer: captures the hook value on every render. */
export function renderCapture<T>(hook: () => T, wrapper?: (children: ReactNode) => ReactElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const box: { current: T | undefined; renders: T[] } = { current: undefined, renders: [] };
  // Wrap top-level hook methods in act() so direct calls in tests flush
  // synchronously, exactly like a user event inside React's root.
  const wrap = (value: T): T => {
    if (!value || typeof value !== "object") return value;
    return new Proxy(value, {
      get(target, prop) {
        const member = Reflect.get(target, prop) as unknown;
        if (typeof member !== "function") return member;
        return (...args: unknown[]) => {
          let result: unknown;
          act(() => {
            result = Reflect.apply(member as (...a: unknown[]) => unknown, target, args);
          });
          return result;
        };
      },
    });
  };
  function Probe() {
    const value = hook();
    const wrapped = wrap(value);
    box.current = wrapped;
    box.renders.push(wrapped);
    return null;
  }
  const tree = wrapper ? wrapper(createElement(Probe)) : createElement(Probe);
  act(() => {
    root.render(tree);
  });
  return {
    box,
    container,
    rerender(nextWrapper?: (children: ReactNode) => ReactElement) {
      const t = nextWrapper ? nextWrapper(createElement(Probe)) : tree;
      act(() => {
        root.render(t);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

export async function flush(rounds = 3) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export async function runPersonSearch(interact: () => void | Promise<void>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await interact();
    await act(async () => vi.advanceTimersByTimeAsync(120));
  } finally {
    vi.useRealTimers();
  }
}
