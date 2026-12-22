// @vitest-environment jsdom
import { act, useEffect, useRef, type ReactNode } from "react";
import { vi, type Mock } from "bun:test";
import type { WebBroadcastService } from "../../../packages/services/src/index.js";
import type {
  AIReqDataSource,
  AIReqEditableRequirementField,
  AIReqProposalTablePreferences,
  AIReqRequirementDetails,
  AIReqRequirementGroup,
  AIReqWorkflowView,
} from "../../../packages/services/src/aireq/index.js";
import { AIReqProvider, useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";
import { AIReqSidePaneProvider } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { TooltipProvider } from "../../../packages/ui/src/components/ui/tooltip.js";
import { PlatformProvider } from "../../../packages/ui/src/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import { StoreProvider } from "../../../packages/ui/src/store/StoreProvider.js";
import { render } from "../support/render.js";
import type { IPlatformService } from "../../../packages/shared/src/platform.js";

export const EMPLOYEE = "s12345678";

let viewportWidth = 1400;
export function setViewportWidth(width: number): void {
  viewportWidth = width;
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class AutoIntersectionObserver {
  constructor(
    private callback: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void,
  ) {}
  observe(target: Element): void {
    this.callback([{ isIntersecting: true, target }]);
  }
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

/** jsdom 缺少 Radix/表格测量所需接口；按可控视口宽度与自动相交补齐。 */
export function installDomStubs(): void {
  setEmployeeId(EMPLOYEE);
  const proto = HTMLElement.prototype;
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false;
  if (!proto.setPointerCapture) proto.setPointerCapture = () => undefined;
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => undefined;
  proto.scrollIntoView ??= () => undefined;
  Element.prototype.getAnimations ??= () => [];
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return viewportWidth;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get() {
      return 800;
    },
  });
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("IntersectionObserver", AutoIntersectionObserver);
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
  window.history.replaceState(null, "", "/");
}

export function makeRequirement(
  overrides: Partial<AIReqRequirementGroup> = {},
): AIReqRequirementGroup {
  return {
    id: "IR001",
    projectId: "project-a",
    releaseId: "release-1",
    title: "导出完整记录",
    originalText: "导出完整记录。",
    submittedBy: "s11111111",
    process: "开发",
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
    projectRoleMembers: [{ projectId: "project-a", employeeId: EMPLOYEE, role: "development" }],
    projects: [
      {
        id: "project-a",
        name: "项目A",
        revision: 0,
        defaultBranch: "main",
        workDirectory: "F:\\code2026\\repo",
        domains: [{ id: "domain-1", name: "领域一" }],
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
        createdAt: "2026-12-01T00:00:00Z",
        requirementCount: 0,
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

export function makeEditableFields(): AIReqEditableRequirementField[] {
  const field = (
    overrides: Partial<AIReqEditableRequirementField>,
  ): AIReqEditableRequirementField => ({
    field: "name",
    label: "标题",
    type: "text",
    required: false,
    options: [],
    value: "导出完整记录",
    ...overrides,
  });
  return [
    field({ field: "name", label: "标题", required: true, value: "导出完整记录" }),
    field({ field: "description", label: "描述", value: "<p>原始描述</p>" }),
    field({
      field: "domain",
      label: "需求空间",
      options: [
        { value: "domain-1", label: "领域一" },
        { value: "domain-2", label: "领域二" },
      ],
      value: "domain-1",
    }),
    field({
      field: "pi",
      label: "PI",
      options: [
        { value: "release-1", label: "发布一" },
        { value: "release-2", label: "发布二" },
      ],
      value: "release-1",
    }),
    field({
      field: "iterateId",
      label: "迭代",
      options: [{ value: "it-1", label: "迭代1" }],
      value: "it-1",
    }),
    field({ field: "estimatedWorkloadManday", label: "预估工作量", type: "number", value: 3 }),
    field({
      field: "process",
      label: "进展",
      options: ["初始", "分析", "开发", "测试", "完成"].map((value) => ({ value, label: value })),
      value: "开发",
    }),
    field({
      field: "priorityLevel",
      label: "优先级",
      options: ["高", "中", "低"].map((value) => ({ value, label: value })),
      value: "高",
    }),
    field({
      field: "serviceName",
      label: "微服务",
      type: "array",
      options: [
        { value: "svc-a", label: "服务A" },
        { value: "svc-b", label: "服务B" },
      ],
      value: ["svc-a"],
    }),
    field({ field: "owner", label: "需求提出人", value: "s22222222" }),
    field({ field: "seId", label: "设计责任人", value: "s33333333" }),
    field({ field: "de", label: "开发责任人", value: "s44444444" }),
    field({ field: "te", label: "测试责任人", value: "s55555555" }),
    field({ field: "delivererOwner", label: "当前责任人", value: "s66666666" }),
    field({
      field: "relatedOwner",
      label: "关联责任人",
      type: "array",
      value: ["s77777777", { legacy: 1 }],
    }),
    field({
      field: "developEndTime",
      label: "计划开发结束",
      type: "date",
      value: "2026-12-01T18:00:00",
    }),
    field({ field: "needBreak", label: "是否需要分解", type: "boolean", value: true }),
    field({ field: "labels", label: "标签", type: "array", value: ["甲"] }),
    field({ field: "customNote", label: "自定义备注", value: "备注值" }),
  ];
}

export function makeDetails(
  overrides: Partial<AIReqRequirementDetails> = {},
): AIReqRequirementDetails {
  return {
    description: "完整需求正文。\n\n第二段说明。",
    fields: [
      { name: "piName", value: "发布一" },
      { name: "delivererOwner", value: "s66666666" },
      { name: "createDate", value: "2026-11-12" },
      { name: "priorityLevel", value: "高" },
      { name: "labels", value: "[]" },
      { name: "name", value: "导出完整记录" },
      { name: "needBreak", value: "true" },
      { name: "owner", value: "s22222222" },
      { name: "emptyNote", value: "" },
    ],
    operationHistory: [],
    ...overrides,
  };
}

export type FakeSource = AIReqDataSource;

export function makeSource(
  view: AIReqWorkflowView = makeView(),
  capabilityOverrides: Partial<AIReqDataSource["capabilities"]> = {},
  prefs: AIReqProposalTablePreferences | null = null,
): FakeSource {
  const source: AIReqDataSource = {
    readSystemAllowlist: vi.fn(async () => ({ revision: 0, members: [] })),
    importSystemAllowlist: vi.fn(async () => ({ revision: 1, members: [] })),
    exportSystemAllowlist: vi.fn(async () => new Uint8Array()),
    importProjectRoleMembers: vi.fn(async () => ({ added: 0, skipped: 0 })),
    searchDirectoryPeople: vi.fn(async () => [
      {
        account: "s87654321",
        employeeNumber: "87654321",
        nameZh: "李四",
        nameEn: "Li Si",
        nickname: "lisi",
      },
    ]),
    clientId: "test-client",
    capabilities: {
      canSendToRedZone: true,
      canAccessCloudComments: true,
      canEditCloudRequirements: true,
      canDeleteCloudRequirements: true,
      canConfigureProjectRepository: true,
      workflowCommands: [],
      ...capabilityOverrides,
    },
    readWorkflow: vi.fn(async () => view),
    listRecentDiscussions: vi.fn(async () => []),
    refreshProjects: vi.fn(async () => view),
    readRequirementDetails: vi.fn(async () => makeDetails()),
    createRequirement: vi.fn(async () => ({ status: "confirmed" as const, irId: "IR900" })),
    deleteRequirement: vi.fn(async () => ({ status: "confirmed" as const, irId: "IR001" })),
    readRequirementEditFields: vi.fn(async () => makeEditableFields()),
    editRequirementField: vi.fn(async () => ({
      status: "confirmed" as const,
      target: { projectId: "project-a", irId: "IR001" },
      detail: makeDetails(),
    })),
    readRequirementImage: vi.fn<AIReqDataSource["readRequirementImage"]>(async () => [
      "image/png",
      "png",
      new Uint8Array([137, 80, 78, 71]),
    ]),
    readRequirementComments: vi.fn(async () => []),
    addRequirementComment: vi.fn<AIReqDataSource["addRequirementComment"]>(
      async (_target, body) => ({
        id: "comment-new",
        body,
      }),
    ),
    addRequirementDocumentComment: vi.fn(async () => ({ id: "doc-comment", body: "" })),
    deleteRequirementComment: vi.fn(async () => null),
    syncRequirementList: vi.fn(async () => ({
      status: "confirmed" as const,
      sequence: 7,
      projectCount: 2,
      count: 7,
      documentCount: 3,
    })),
    readHandoffStatus: vi.fn(async () => ({
      zone: capabilityOverrides.canSendToRedZone === false ? "red" as const : "yellow" as const,
      status: "idle" as const,
    })),
    acknowledgeBasis: vi.fn(async () => { throw new Error("No pending basis in this fixture."); }),
    readTeamModels: vi.fn(async () => ({ revision: "0", roles: [], models: [] })),
    updateTeamModels: vi.fn(async () => { throw new Error("No models in this fixture."); }),
    readProposalTablePreferences: vi.fn(async () => prefs),
    saveProposalTablePreferences: vi.fn<AIReqDataSource["saveProposalTablePreferences"]>(
      async (preferences) => preferences,
    ),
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
        operationId: "r1",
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
  return source;
}

export interface PlatformMock {
  service: IPlatformService;
  writeClipboardText: Mock<(text: string) => Promise<void>>;
}

export function makePlatform(
  overrides: {
    writeClipboardText?: (text: string) => Promise<void>;
  } = {},
): PlatformMock {
  const writeClipboardText = vi.fn<IPlatformService["writeClipboardText"]>(
    overrides.writeClipboardText ?? (async () => undefined),
  );
  const service: IPlatformService = {
    writeClipboardText,
    openExternal: vi.fn(() => undefined),
    saveFile: vi.fn(async () => ({ success: true })),
    downloadPublishedFile: vi.fn(async () => undefined),
    changeInterfaceZoom: vi.fn(),
    reportTelemetryEvent: vi.fn(async () => undefined),
    reportArmsCustomEvent: vi.fn(async () => undefined),
  };
  return { service, writeClipboardText };
}

const broadcast: WebBroadcastService = {
  onMessage: () => ({ dispose: () => {} }),
  send: async () => {},
};

/** 表格的查询更新只在 proposals 主视图生效；就绪后切入该视图，与产品入口一致。 */
function ProposalsMainViewMount() {
  const ai = useAIReq()!;
  const done = useRef(false);
  const ready = ai.selectionReady;
  useEffect(() => {
    if (done.current || !ready) return;
    done.current = true;
    ai.setMainView("proposals");
  }, [ai, ready]);
  return null;
}

export function Providers({
  source,
  platform,
  children,
  withAIReq = true,
  withSidePane = false,
  withStore = false,
  proposalsMainView = false,
}: {
  source: FakeSource;
  platform?: PlatformMock;
  children: ReactNode;
  withAIReq?: boolean;
  withSidePane?: boolean;
  withStore?: boolean;
  proposalsMainView?: boolean;
}) {
  const plat = platform ?? makePlatform();
  let node: ReactNode = children;
  if (proposalsMainView && withAIReq)
    node = (
      <>
        {node}
        <ProposalsMainViewMount />
      </>
    );
  if (withSidePane) node = <AIReqSidePaneProvider>{node}</AIReqSidePaneProvider>;
  if (withAIReq) node = <AIReqProvider>{node}</AIReqProvider>;
  node = <AIReqDataSourceProvider source={source}>{node}</AIReqDataSourceProvider>;
  node = (
    <PlatformProvider platform={plat.service}>
      <TooltipProvider>{node}</TooltipProvider>
    </PlatformProvider>
  );
  if (withStore) node = <StoreProvider broadcastService={broadcast}>{node}</StoreProvider>;
  return <ZCodeIntlProvider>{node}</ZCodeIntlProvider>;
}

export function renderWith(
  source: FakeSource,
  node: ReactNode,
  options: {
    platform?: PlatformMock;
    withAIReq?: boolean;
    withSidePane?: boolean;
    withStore?: boolean;
    proposalsMainView?: boolean;
  } = {},
) {
  installDomStubs();
  const wrap = (next: ReactNode) => (
    <Providers
      source={source}
      platform={options.platform}
      withAIReq={options.withAIReq}
      withSidePane={options.withSidePane ?? true}
      withStore={options.withStore}
      proposalsMainView={options.proposalsMainView ?? options.withAIReq ?? true}
    >
      {next}
    </Providers>
  );
  const rendered = render(wrap(node));
  return {
    ...rendered,
    rerender: (next: ReactNode) => rendered.rerender(wrap(next)),
  };
}

export async function flushAsync(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

export async function waitFor(assertion: () => void): Promise<void> {
  // Zero-delay Bun timers can finish every retry before a jsdom frame or a debounce fires.
  const deadline = performance.now() + 500;
  for (;;) {
    try {
      assertion();
      return;
    } catch (cause) {
      if (performance.now() >= deadline) throw cause;
      await settle(10);
    }
  }
}

export function click(element: Element | null | undefined): void {
  if (!element) throw new Error("missing click target");
  act(() => {
    (element as HTMLElement).focus?.();
    (element as HTMLElement).click();
  });
}

export function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  act(() => {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function clickCheckbox(label: Element): void {
  const box = label.querySelector('[role="checkbox"]');
  if (!box) throw new Error("missing checkbox in label");
  click(box);
}

export function keyDown(element: Element, init: KeyboardEventInit & { key: string }): void {
  act(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });
}

export function buttonByLabel(container: ParentNode, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === label,
  );
  if (!found) {
    throw new Error(
      `missing button aria-label=${label}; have: ${[...container.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim()).join(" | ")}`,
    );
  }
  return found;
}

export function buttonsByLabel(container: ParentNode, label: string): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

export function buttonByText(container: ParentNode, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.trim().includes(text),
  );
  if (!found) throw new Error(`missing button containing ${text}`);
  return found;
}

export async function settle(ms = 30): Promise<void> {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    await promise;
  });
}

/** Radix Select 在 jsdom 里经键盘打开、pointerup 选中。 */
export function openSelect(trigger: Element): void {
  act(() => {
    (trigger as HTMLElement).focus();
  });
  act(() => {
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
}

export function pickItem(element: Element): void {
  act(() => {
    element.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    element.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
      }),
    );
  });
  act(() => {
    (element as HTMLElement).click();
  });
}

export function optionByText(text: string): HTMLElement {
  const found = [
    ...document.body.querySelectorAll<HTMLElement>("[role='option'],[role='menuitem']"),
  ].find((el) => el.textContent?.includes(text));
  if (!found) throw new Error(`missing option containing ${text}`);
  return found;
}

export async function selectOption(trigger: Element, text: string): Promise<void> {
  openSelect(trigger);
  await settle(30);
  pickItem(optionByText(text));
  await settle(30);
}
