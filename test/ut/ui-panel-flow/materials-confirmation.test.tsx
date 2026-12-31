// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, vi } from "bun:test";
import { useAIReq } from "../../../packages/ui/src/aireq/AIReqContext.js";
import type {
  AIReqDocumentValidation,
  AIReqSelection,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";
import { AIReqMaterialsPane } from "../../../packages/ui/src/aireq/documents/AIReqMaterialsPane.js";
import { useAIReqSidePane } from "../../../packages/ui/src/aireq/side-pane/AIReqSidePaneContext.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeMaterial,
  makeRequirement,
  makeSource,
  makeView,
  openSelect,
  polyfillDom,
  selectOption,
  withAIReq,
} from "../ui-workbench/helpers.js";

polyfillDom();
beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

const target = { projectId: "project-a", irId: "IR001" };
const body = makeMaterial();
const design = makeMaterial({
  path: "docs/areq/IR001/SR-001/design.md",
  srId: "SR-001",
  kind: "sr",
  sha256: "design-draft",
  content: "新增导出队列设计。",
});
const plan = makeMaterial({
  path: "docs/areq/IR001/SR-001/test-plan.md",
  srId: "SR-001",
  kind: "sr",
  sha256: "test-draft",
  content: "核对导出文件的排序和行数。",
});
const archivedConfirmation = { employeeId: "s87654321", confirmedAt: "2026-11-12T08:00:00Z" };
const landedBasis = { id: "basis-v1", version: 1, landed: true, requiresAcknowledgement: false };
const group = makeRequirement({
  documentVersion: { number: 4 },
  sessions: [
    { ...target, sessionId: "session-requirements", phase: "requirements" },
    { ...target, sessionId: "session-solution", phase: "solution" },
  ],
});

function setup(
  initial: AIReqWorkflowView,
  options: {
    initialPath?: string;
    initialVersion?: number;
    selection?: AIReqSelection;
    validation?: AIReqDocumentValidation;
    confirmVersion?: (snapshot: string) => Promise<AIReqDocumentValidation | undefined>;
  } = {},
) {
  const source = makeSource(initial);
  const validateVersion = vi.fn<() => Promise<AIReqDocumentValidation>>(
    async () =>
      options.validation ?? {
        scope: "requirements",
        files: [body],
        version: 4,
        snapshot: "check-4",
        fileCount: 1,
        issues: [],
      },
  );
  const confirmVersion = options.confirmVersion ?? vi.fn(async () => undefined);
  const retryMaterial = vi.fn(async () => true);
  function Controls() {
    const ai = useAIReq()!;
    const pane = useAIReqSidePane();
    return (
      <>
        <button onClick={() => ai.select({ ...target, discussionPhase: "requirements" })}>
          进入需求讨论
        </button>
        <button onClick={pane.toggleFullView}>切换完整视图</button>
        <output aria-label="当前讨论">
          {ai.mainView}:{ai.selection.discussionPhase}
        </output>
        <output aria-label="当前布局">{pane.fullView ? "完整视图" : "并排视图"}</output>
      </>
    );
  }
  const tree = (view: AIReqWorkflowView) =>
    withAIReq(
      source,
      <>
        <Controls />
        <AIReqMaterialsPane
          view={view}
          selection={options.selection ?? target}
          releaseId="release-1"
          initialPath={options.initialPath}
          initialVersion={options.initialVersion}
          active
          validateVersion={validateVersion}
          confirmVersion={confirmVersion}
          retryMaterial={retryMaterial}
          restoreDocument={source.restoreDocument}
          reload={async () => {}}
        />
      </>,
    );
  const view = render(tree(initial));
  return {
    ...view,
    source,
    confirmVersion,
    validateVersion,
    retryMaterial,
    update(next: AIReqWorkflowView) {
      view.rerender(tree(next));
    },
  };
}

async function nextFrame() {
  const gate = deferred<void>();
  requestAnimationFrame(() => gate.resolve());
  await act(async () => {
    await gate.promise;
  });
}

it("forgets a removed file selection instead of jumping back when that document returns", async () => {
  const complete = makeView({ requirements: [group], materials: [body, design, plan] });
  const { container, update } = setup(complete, { initialPath: plan.path });
  await flush();
  const reader = () => container.querySelector("[data-testid='material']");
  expect(reader()?.textContent).toContain("核对导出文件的排序和行数。");
  update({ ...complete, materials: [body, design] });
  expect(reader()?.textContent).toContain("导出完整记录。");
  update(complete);
  expect(reader()?.textContent).toContain("导出完整记录。");
  expect(reader()?.textContent).not.toContain("核对导出文件的排序和行数。");
});

it("distinguishes an unavailable history link from a saved version with no files, and can return to latest", async () => {
  const history = makeRequirement({
    ...group,
    documentHistory: [
      { number: 1, confirmation: archivedConfirmation, materials: [], srs: [] },
      { number: 2, confirmation: archivedConfirmation, materials: [], srs: [] },
    ],
  });
  const { container } = setup(makeView({ requirements: [history] }), { initialVersion: 3 });
  await flush();
  expect(container.querySelector("[data-aireq-version-status]")?.textContent).toBe("V3");
  expect(container.textContent).toContain("此历史版本暂不可用。");
  const picker = buttonByLabel(container, "选择文档版本");
  openSelect(picker);
  await flush();
  expect([...document.querySelectorAll("[role='option']")].map((item) => item.textContent)).toEqual(
    ["最新版本 · V4 · 草稿", "V2 · 已定版", "V1 · 已定版"],
  );
  selectOption(document.body, "V2 · 已定版");
  expect(container.textContent).toContain("此版本没有文件。");
  expect(container.querySelector("[data-testid='confirm-document-version']")).toBeNull();
  openSelect(picker);
  await flush();
  selectOption(document.body, "最新版本 · V4 · 草稿");
  expect(container.textContent).toContain("导出完整记录。");
  expect(buttonByLabel(container, "检查定版条件")).toBeTruthy();
});

it("never offers to retry an archived file read, but the same file can be retried in latest", async () => {
  const unreadable = { ...body, content: undefined, error: "历史正文读取失败", valid: false };
  const view = makeView({
    requirements: [
      {
        ...group,
        documentHistory: [
          { number: 3, confirmation: archivedConfirmation, materials: [unreadable], srs: [] },
        ],
      },
    ],
    materials: [{ ...unreadable, error: "当前正文读取失败" }],
  });
  const { container, retryMaterial } = setup(view, { initialVersion: 3 });
  await flush();
  expect(container.querySelector("[role='alert']")?.textContent).toContain("历史正文读取失败");
  expect(container.querySelector("[data-testid='material-retry']")).toBeNull();
  openSelect(buttonByLabel(container, "选择文档版本"));
  await flush();
  selectOption(document.body, "最新版本 · V4 · 草稿");
  expect(container.querySelector("[role='alert']")?.textContent).toContain("当前正文读取失败");
  await click(buttonByLabel(container, "重新读取文档"));
  expect(retryMaterial).toHaveBeenCalledWith({
    ...target,
    releaseId: "release-1",
    path: body.path,
    sha256: body.sha256,
  });
});

it("routes an empty solution workspace into its solution discussion and then hides the redundant action", async () => {
  const { container } = setup(
    makeView({
      requirements: [
        {
          ...group,
          documentVersion: undefined,
          basis: landedBasis,
          sessions: group.sessions.filter((session) => session.phase === "solution"),
        },
      ],
      materials: [],
    }),
  );
  await flush();
  expect(container.textContent).toContain("在方案讨论中编写设计和测试方案。");
  await click(buttonByLabel(container, "讨论方案"));
  expect(container.querySelector("output[aria-label='当前讨论']")?.textContent).toBe(
    "chat:solution",
  );
  expect(container.querySelector("[data-testid='materials-pane'] button")).toBeNull();
});

it("groups the checked solution manifest by SR and reads the selected file with keyboard focus", async () => {
  const { container } = setup(
    makeView({ requirements: [group], materials: [body, design, plan] }),
    {
      validation: {
        scope: "solution",
        version: 4,
        files: [body, design, plan],
        snapshot: "solution-4",
        fileCount: 3,
        issues: [],
      },
    },
  );
  await flush();
  await click(buttonByLabel(container, "检查定版条件"));
  expect(container.textContent).toContain("方案 V4 · 3 个文件");
  const manifest = container.querySelector<HTMLDetailsElement>("details")!;
  manifest.open = true;
  expect(manifest.textContent).toContain("SR · SR-001");
  expect(manifest.textContent).toContain("IR 共享材料");
  const file = manifest.querySelector<HTMLButtonElement>(`button[title='${plan.path}']`)!;
  await click(file);
  await nextFrame();
  const reader = container.querySelector("[data-testid='material']");
  expect(reader?.textContent).toContain("核对导出文件的排序和行数。");
  expect(document.activeElement).toBe(reader);
  expect(manifest.open).toBe(false);
});

it("leaves document full view to repair only the failing solution files", async () => {
  const { container } = setup(makeView({ requirements: [group], materials: [body, design] }), {
    validation: {
      scope: "solution",
      version: 4,
      files: [body, design],
      snapshot: "solution-4",
      fileCount: 2,
      issues: [{ kind: "missing", path: plan.path, reason: "未编写测试方案" }],
    },
  });
  await flush();
  await click(buttonByLabel(container, "进入需求讨论"));
  await click(buttonByLabel(container, "切换完整视图"));
  expect(container.querySelector("output[aria-label='当前布局']")?.textContent).toBe("完整视图");
  await click(buttonByLabel(container, "检查定版条件"));
  expect(container.textContent).toContain("未编写测试方案");
  expect(container.textContent).not.toContain("不合法的文件");
  expect(container.textContent).not.toContain("前往需求 Agent");
  await click(buttonByLabel(container, "前往方案 Agent"));
  expect(container.querySelector("output[aria-label='当前布局']")?.textContent).toBe("并排视图");
  expect(container.querySelector("output[aria-label='当前讨论']")?.textContent).toBe(
    "chat:solution",
  );
  expect(container.querySelector("[data-testid='document-validation-issues']")).toBeNull();
});

it("keeps the requirement body read-only inside the solution phase even with a matching restore baseline", async () => {
  const view = makeView({
    requirements: [
      {
        ...group,
        basis: landedBasis,
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "session-requirements",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [body, design],
        },
      },
    ],
    materials: [body, design],
  });
  const { container } = setup(view, {
    initialPath: body.path,
    selection: { ...target, discussionPhase: "solution" },
  });
  await flush();
  expect(container.querySelector("[data-testid='material']")?.textContent).toContain(
    "导出完整记录。",
  );
  expect(container.querySelector("[data-testid='document-restore-open']")).toBeNull();
  openSelect(buttonByLabel(container, "文档目录"));
  await flush();
  expect(document.querySelector("[role='listbox']")?.textContent).toContain("SR-001");
  selectOption(document.body, "技术方案");
  expect(container.querySelector("[data-testid='material']")?.textContent).toContain(
    "新增导出队列设计。",
  );
  expect(buttonByLabel(container, "对照旧版并恢复")).toBeTruthy();
});

it("keeps the selected solution readable when its basis is pending, without restore or confirmation", async () => {
  const waiting = makeView({
    requirements: [
      {
        ...group,
        basis: { id: "basis-v2", version: 2, landed: false, requiresAcknowledgement: true },
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "session-solution",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [design],
        },
      },
    ],
    materials: [body, design],
  });
  const { container } = setup(waiting, {
    selection: { ...target, discussionPhase: "solution" },
    initialPath: design.path,
  });
  await flush();
  expect(container.querySelector("[data-testid='material']")?.textContent).toContain("新增导出队列设计。");
  const basis = container.querySelector("[aria-label='当前需求依据']");
  expect(basis?.textContent).toContain("V2");
  expect(basis?.textContent).toContain("正文待落地");
  expect(basis?.querySelector("button")).toBeNull();
  expect(container.querySelector("[aria-label='定版核对']")).toBeNull();
  expect(container.querySelector("[data-testid='document-restore-open']")).toBeNull();
});

it("shows a readable recovery view instead of rendering malformed dependency JSON as Markdown", async () => {
  const malformed = '{ "SR-001": ["SR-999"] }';
  const dependencies = makeMaterial({
    path: "docs/areq/IR001/sr-dependencies.json",
    content: malformed,
  });
  const { container } = setup(
    makeView({
      requirements: [group],
      materials: [body, dependencies],
      srs: [{ ...target, id: "SR-001", title: "导出记录 · 队列", documentPath: design.path }],
    }),
  );
  await flush();
  openSelect(buttonByLabel(container, "文档目录"));
  await flush();
  selectOption(document.body, "SR 依赖");
  const fallback = container.querySelector("[aria-label='SR 依赖原文件']");
  expect(fallback?.querySelector("[role='alert']")?.textContent).toContain("以下为原始依赖文件");
  expect(fallback?.querySelector("pre")?.textContent).toBe(malformed);
  expect(container.querySelector("[data-testid='material-document']")).toBeNull();
});

it("replaces the approve action with server-reported issues when files fail final confirmation", async () => {
  const pending = deferred<AIReqDocumentValidation>();
  const confirmVersion = vi.fn(() => pending.promise);
  const { container } = setup(makeView({ requirements: [group] }), { confirmVersion });
  await flush();
  await click(buttonByLabel(container, "检查定版条件"));
  await click(buttonByLabel(container, "确认需求 V4 定版（1 个文件）"));
  expect(buttonByLabel(container, "正在定版…").disabled).toBe(true);
  expect(confirmVersion).toHaveBeenCalledWith("check-4");
  await act(async () => {
    pending.resolve({
      scope: "requirements",
      version: 4,
      files: [body],
      snapshot: "check-4",
      fileCount: 1,
      issues: [{ kind: "invalid", path: body.path, reason: "需求正文缺少验收标准" }],
    });
  });
  expect(container.textContent).toContain("需求正文缺少验收标准");
  expect(container.textContent).not.toContain("确认需求 V4 定版");
  expect(buttonByLabel(container, "重新检查").disabled).toBe(false);
});

it("shows the actual employee number returned by basis acknowledgement instead of trimming it as an account", async () => {
  const pendingBasis = { id: "basis-v2", version: 2, landed: true, requiresAcknowledgement: true };
  const acknowledgedBasis = {
    ...pendingBasis,
    requiresAcknowledgement: false,
    acknowledgedBy: "wx1234567",
    acknowledgedAt: Date.UTC(2026, 10, 12, 8, 0),
  };
  const base = makeView({
    requirements: [{ ...group, basis: pendingBasis }],
    materials: [body],
  });
  const { container, source, update } = setup(base, {
    selection: { ...target, discussionPhase: "solution" },
    initialPath: body.path,
  });
  await flush();
  expect(container.querySelector("[aria-label='当前需求依据']")?.textContent).toContain(
    "确认已核对需求 V2",
  );
  vi.mocked(source.acknowledgeBasis).mockResolvedValueOnce(acknowledgedBasis);
  await click(buttonByLabel(container, "确认已核对需求 V2"));
  await flush();
  expect(source.acknowledgeBasis).toHaveBeenCalledWith({
    ...target,
    basisId: pendingBasis.id,
    operationId: expect.any(String),
  });
  update({ ...base, requirements: [{ ...group, basis: acknowledgedBasis }] });
  const basis = container.querySelector<HTMLElement>("[aria-label='当前需求依据']");
  expect(basis?.textContent).toContain("核对人 wx1234567");
  expect(basis?.textContent).not.toContain("核对人 x1234567");
});

it("shows confirmation for the checked version after it becomes historical, not the new draft", async () => {
  const view = makeView({ requirements: [group] });
  const { container, update } = setup(view, {
    validation: {
      scope: "requirements",
      files: [],
      snapshot: "no-version",
      fileCount: 0,
      issues: [],
    },
  });
  await flush();
  await click(buttonByLabel(container, "检查定版条件"));
  expect(container.textContent).toContain("需求 V— · 0 个文件");
  const confirmation = {
    employeeId: "s87654321",
    employeeNumber: "12345678",
    confirmedAt: "2026-11-12T08:00:00Z",
  };
  update({
    ...view,
    requirements: [
      {
        ...group,
        documentVersion: { number: 5 },
        documentHistory: [{ number: 4, confirmation, materials: [body], srs: [] }],
      },
    ],
  });
  const footer = container.querySelector<HTMLElement>("[aria-label='定版核对']")!;
  expect(footer.textContent).toContain("V4 · 已定版");
  expect(footer.textContent).toContain("确认人 12345678");
  expect(footer.textContent).not.toContain("87654321");
  expect(footer.querySelector("time")?.dateTime).toBe(confirmation.confirmedAt);
  expect(container.querySelector("[data-aireq-version-status]")?.textContent).toBe("V5 · 草稿");
  await click(buttonByLabel(footer, "关闭"));
  expect(document.activeElement).toBe(container.querySelector("[data-aireq-version-status]"));
  expect(buttonByLabel(footer, "检查定版条件")).toBeTruthy();
});
