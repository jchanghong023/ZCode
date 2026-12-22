// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { vi } from "bun:test";
import type { IPlatformService } from "@zcode/shared";
import type {
  AIReqDataSource,
  AIReqMaterialView,
  AIReqProposalTablePreferences,
  AIReqRequirementGroup,
  AIReqWorkflowView,
} from "../../../packages/services/src/aireq/index.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { StoreProvider } from "../../../packages/ui/src/store/StoreProvider.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { AIReqProvider } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqSidePaneProvider } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";

/** Radix / panel primitives assume browser APIs jsdom lacks. */
export function polyfillDom() {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {};
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {};
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {};
  if (!proto.scrollTo) proto.scrollTo = () => {};
  if (typeof globalThis.ResizeObserver === "undefined") {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
}

export const EMPLOYEE_ID = "s12345678";

export function initEmployee() {
  setEmployeeId(EMPLOYEE_ID);
}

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
    revision: 3,
    srIds: [],
    sessions: [],
    documentHistory: [],
    documentReviews: [],
    ...overrides,
  };
}

export function makeMaterial(overrides: Partial<AIReqMaterialView> = {}): AIReqMaterialView {
  return {
    projectId: "project-a",
    irId: "IR001",
    path: "docs/areq/IR001/requirements.md",
    sha256: "sha-current",
    size: 12,
    kind: "ir",
    valid: true,
    content: "# 需求正文\n\n导出完整记录。",
    ...overrides,
  };
}

export function makeView(overrides: Partial<AIReqWorkflowView> = {}): AIReqWorkflowView {
  return {
    projectRoleMembers: [{ projectId: "project-a", employeeId: EMPLOYEE_ID, role: "development" }],
    projects: [
      {
        id: "project-a",
        name: "项目A",
        revision: 2,
        defaultBranch: "main",
        repositoryUrl: "ssh://git@example.com/team/a.git",
        workDirectory: "/srv/areq/project-a",
      },
      {
        id: "project-b",
        name: "项目B",
        revision: 1,
        defaultBranch: "develop",
        repositoryUrl: "https://git.example.com/team/b.git",
        workDirectory: "/srv/areq/project-b",
      },
    ],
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
      {
        id: "release-2",
        projectId: "project-a",
        title: "发布二",
        createdAt: "2026-11-02T00:00:00Z",
        requirementCount: 2,
        completedRequirementCount: 1,
        confirmedRequirementCount: 0,
      },
    ],
    revision: 7,
    requirements: [makeRequirement()],
    srs: [],
    materials: [makeMaterial()],
    ...overrides,
  };
}

export interface PromptState {
  saved: Record<string, string>;
  revision: number;
}

export function makePrompts(initial: PromptState = { saved: {}, revision: 1 }) {
  const state = { ...initial, draft: { ...initial.saved } };
  const prompts = {
    read: vi.fn(() => ({
      saved: { ...state.saved },
      draft: { ...state.draft },
      revision: state.revision,
    })),
    updateDraft: vi.fn((value: Record<string, string>) => {
      state.draft = { ...value };
    }),
    save: vi.fn(async (value: Record<string, string>, expectedRevision: number) => {
      if (expectedRevision !== state.revision) throw new Error("revision conflict");
      state.saved = { ...value };
      state.draft = { ...value };
      state.revision += 1;
    }),
  };
  return { prompts, state };
}

export interface FakeSource extends AIReqDataSource {
  prompts?: NonNullable<AIReqDataSource["prompts"]> & {
    save(value: Record<string, string>, expectedRevision: number): Promise<void>;
  };
  projects: Required<NonNullable<AIReqDataSource["projects"]>>;
  subscribeListeners: Set<() => void>;
  promptState: PromptState & { draft: Record<string, string> };
}

export function makeSource(
  view: AIReqWorkflowView = makeView(),
  options: { promptState?: PromptState; canConfigureRepository?: boolean } = {},
): FakeSource {
  const { prompts, state } = makePrompts(options.promptState);
  const listeners = new Set<() => void>();
  return {
    readSystemAllowlist: vi.fn(async () => ({ revision: 0, members: [] })),
    importSystemAllowlist: vi.fn(async () => ({ revision: 1, members: [] })),
    exportSystemAllowlist: vi.fn(async () => new Uint8Array()),
    importProjectRoleMembers: vi.fn(async () => ({ added: 0, skipped: 0 })),
    searchDirectoryPeople: vi.fn(async () => []),
    clientId: "workbench-client",
    capabilities: {
      canSendToRedZone: true,
      canAccessCloudComments: true,
      canEditCloudRequirements: true,
      canDeleteCloudRequirements: true,
      canConfigureProjectRepository: options.canConfigureRepository ?? true,
      workflowCommands: [],
    },
    initialProjectId: undefined,
    refreshIdentity: vi.fn(async () => undefined),
    readWorkflow: vi.fn(async () => view),
    listRecentDiscussions: vi.fn(async () => []),
    refreshProjects: vi.fn(async () => view),
    readRequirementDetails: vi.fn(async () => ({
      description: "原始正文",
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
    readRequirementImage: vi.fn<AIReqDataSource["readRequirementImage"]>(async () => [
      "image/png",
      "png",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    ]),
    readRequirementComments: vi.fn(async () => []),
    addRequirementComment: vi.fn(async () => ({ id: "1", body: "" })),
    addRequirementDocumentComment: vi.fn(async () => ({ id: "1", body: "" })),
    deleteRequirementComment: vi.fn(async () => null),
    syncRequirementList: vi.fn(async () => ({
      status: "confirmed" as const,
      sequence: 4,
      projectCount: 2,
      count: 3,
      documentCount: 1,
    })),
    readHandoffStatus: vi.fn(async () => ({ zone: "yellow" as const, status: "idle" as const })),
    acknowledgeBasis: vi.fn(async () => { throw new Error("No pending basis in this fixture."); }),
    readTeamModels: vi.fn(async () => ({ revision: "0", roles: [], models: [] })),
    updateTeamModels: vi.fn(async () => { throw new Error("No models in this fixture."); }),
    readProposalTablePreferences: vi.fn(async () => null),
    saveProposalTablePreferences: vi.fn(async (prefs: AIReqProposalTablePreferences) => prefs),
    validateDocumentVersion: vi.fn(async () => ({
      scope: "requirements" as const,
      files: [{ path: "docs/areq/IR001/requirements.md", sha256: "sha-current", size: 12 }],
      version: 4,
      snapshot: "snapshot-4",
      fileCount: 1,
      issues: [],
    })),
    restoreDocument: vi.fn(async () => undefined),
    subscribeWorkflow: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    command: vi.fn(async () => ({
      projectId: "project-a",
      irId: "IR001",
      receipt: {
        operationId: "r1",
        type: "confirmDocumentVersion",
        status: "completed" as const,
        startedAt: "2026-11-12T00:00:00Z",
        revision: 8,
      },
    })),
    resolveSession: vi.fn(() => undefined),
    retryMaterial: vi.fn(async () => true),
    retrySession: vi.fn(async () => undefined),
    clearDiscussionHistory: vi.fn(async () => undefined),
    resolveWorkspace: vi.fn(() => ({ identity: "test", kind: "unavailable" as const })),
    dispose: vi.fn(async () => undefined),
    projects: {
      saveRepository: vi.fn(async () => undefined),
      readDevelopmentRoot: vi.fn(() => "/srv/areq/project-a"),
    },
    prompts,
    subscribeListeners: listeners,
    promptState: state,
  };
}

export interface PlatformStub {
  service: IPlatformService;
  clipboard: string[];
  fail: boolean;
}

export function makePlatform(): PlatformStub {
  const stub: PlatformStub = {
    clipboard: [],
    fail: false,
    service: {
      saveFile: async () => ({ success: true }),
      downloadPublishedFile: async () => undefined,
      writeClipboardText: async (value: string) => {
        if (stub.fail) throw new Error("clipboard denied");
        stub.clipboard.push(value);
      },
      changeInterfaceZoom: () => undefined,
      openExternal: () => undefined,
      reportTelemetryEvent: async () => undefined,
      reportArmsCustomEvent: async () => undefined,
    },
  };
  return stub;
}

function fakeBroadcastService() {
  return {
    onMessage: () => ({ dispose: () => {} }),
    send: vi.fn(async () => {}),
  };
}

/** Intl + store + platform + tooltip + 数据源；AIReqProvider 由 withAIReq 叠加。 */
export function Providers({
  source,
  platform,
  children,
}: {
  source: AIReqDataSource;
  platform?: IPlatformService;
  children: ReactNode;
}) {
  return (
    <ZCodeIntlProvider>
      <StoreProvider broadcastService={fakeBroadcastService()}>
        <PlatformProvider platform={platform ?? makePlatform().service}>
          <TooltipProvider>
            <AIReqDataSourceProvider source={source}>{children}</AIReqDataSourceProvider>
          </TooltipProvider>
        </PlatformProvider>
      </StoreProvider>
    </ZCodeIntlProvider>
  );
}

/** 完整 AIReq 工作台栈：数据源 + AIReqProvider + 侧栏 Provider。 */
export function withAIReq(
  source: AIReqDataSource,
  children: ReactNode,
  platform?: IPlatformService,
) {
  return (
    <Providers source={source} platform={platform}>
      <AIReqProvider>
        <AIReqSidePaneProvider>{children}</AIReqSidePaneProvider>
      </AIReqProvider>
    </Providers>
  );
}

export async function flush(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export function deferred<T>() {
  return Promise.withResolvers<T>();
}

export async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

export function buttonByLabel(root: HTMLElement, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!found)
    throw new Error(
      `button not found: ${label}; have: ${[...root.querySelectorAll("button")]
        .map((b) => b.getAttribute("aria-label") ?? b.textContent)
        .join("|")}`,
    );
  return found as HTMLButtonElement;
}

export function bodyText(): string {
  return document.body.textContent ?? "";
}

export function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Radix Select in jsdom opens from the keyboard; items pick on pointerup. */
export function openSelect(el: Element) {
  act(() => {
    (el as HTMLElement).focus();
  });
  act(() => {
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
}

export function pickSelectItem(el: Element) {
  act(() => {
    el.dispatchEvent(
      new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    el.dispatchEvent(
      new MouseEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    (el as HTMLElement).click();
  });
}

export function selectOption(root: HTMLElement, label: string) {
  const item = [...root.querySelectorAll("[role='option']")].find(
    (el) => el.textContent?.trim() === label || el.textContent?.includes(label),
  );
  if (!item) throw new Error(`option not found: ${label}`);
  pickSelectItem(item);
}
