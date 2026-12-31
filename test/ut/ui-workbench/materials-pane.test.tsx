// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqMaterialsPane } from "../../../packages/ui/src/aireq/documents/AIReqMaterialsPane.js";
import {
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeMaterial,
  makePlatform,
  makeRequirement,
  makeSource,
  makeView,
  openSelect,
  polyfillDom,
  selectOption,
  withAIReq,
  type PlatformStub,
} from "./helpers.js";
import type {
  AIReqMaterialReadRequest,
  AIReqRequirementGroup,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";

polyfillDom();

beforeEach(() => {
  initEmployee();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const DOC_PATH = "docs/areq/IR001/requirements.md";

function viewWith(
  overrides: Partial<AIReqWorkflowView> = {},
  groupOverrides: Partial<AIReqRequirementGroup> = {},
): AIReqWorkflowView {
  return makeView({
    requirements: [makeRequirement(groupOverrides)],
    materials: [makeMaterial()],
    ...overrides,
  });
}

function setup(
  options: {
    view?: AIReqWorkflowView;
    active?: boolean;
    platform?: PlatformStub;
    retryMaterial?: (request: AIReqMaterialReadRequest) => Promise<boolean>;
  } = {},
) {
  const view = options.view ?? viewWith({}, { documentVersion: { number: 4 } });
  const source = makeSource(view);
  const props = {
    validateVersion: vi.fn(async () => ({
      scope: "requirements" as const,
      files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
      version: 4,
      snapshot: "snap-4",
      fileCount: 1,
      issues: [],
    })),
    confirmVersion: vi.fn(async () => undefined),
    retryMaterial: options.retryMaterial ?? vi.fn(async () => true),
    restoreDocument: vi.fn<Parameters<typeof AIReqMaterialsPane>[0]["restoreDocument"]>(
      async () => undefined,
    ),
    reload: vi.fn(async () => undefined),
  };
  const pane = (v: AIReqWorkflowView = view, active = options.active ?? true) => (
    <AIReqMaterialsPane
      view={v}
      selection={{ projectId: "project-a", irId: "IR001" }}
      releaseId="release-1"
      active={active}
      {...props}
    />
  );
  const rendered = render(withAIReq(source, pane(), options.platform?.service));
  return { ...rendered, source, props, pane };
}

describe("AIReqMaterialsPane", () => {
  it("renders the current document body with its version status", async () => {
    setup();
    await flush(4);
    expect(document.querySelector("[data-testid='materials-pane']")).not.toBeNull();
    expect(document.querySelector("[data-testid='material-document']")?.textContent).toContain(
      "导出完整记录。",
    );
    expect(document.querySelector("[data-aireq-version-status]")?.textContent).toContain(
      "V4 · 草稿",
    );
  });

  it("renders nothing when the selection has no group in this release", async () => {
    setup({ view: viewWith({}, { releaseId: "release-2" }) });
    await flush(4);
    expect(document.querySelector("[data-testid='materials-pane']")).toBeNull();
  });

  it("shows the confirmed-by line for a confirmed version", async () => {
    setup({
      view: viewWith(
        {},
        {
          documentVersion: {
            number: 4,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-12T08:00:00Z" },
          },
        },
      ),
    });
    await flush(4);
    expect(document.body.textContent).toContain("确认人");
    expect(document.body.textContent).toContain("87654321");
  });

  it("empty version explains where documents come from and offers the primary discussion", async () => {
    setup({
      view: makeView({
        requirements: [
          makeRequirement({
            sessions: [
              { projectId: "project-a", irId: "IR001", sessionId: "s1", phase: "requirements" },
            ],
          }),
        ],
        materials: [],
      }),
    });
    await flush(4);
    expect(document.body.textContent).toContain("暂无文档");
    expect(document.body.textContent).toContain("在需求讨论中整理需求");
    expect(buttonByLabel(document.body, "讨论需求")).toBeTruthy();
  });

  it("switches to a historical version and hides current-version actions there", async () => {
    const view = viewWith(
      {},
      {
        documentVersion: { number: 4 },
        documentHistory: [
          {
            number: 3,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
            materials: [makeMaterial({ sha256: "sha-v3", content: "历史版本正文" })],
            srs: [],
          },
        ],
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "sess-1",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
        },
      },
    );
    setup({ view });
    await flush(4);
    // Current version offers the restore comparison.
    expect(document.querySelector("[data-testid='document-restore-open']")).not.toBeNull();

    const trigger = document.querySelector("[data-testid='document-version-select']");
    expect(trigger).toBeTruthy();
    openSelect(trigger as Element);
    await flush(2);
    selectOption(document.body, "V3 · 已定版");
    await flush(4);
    expect(document.querySelector("[data-testid='material-document']")?.textContent).toContain(
      "历史版本正文",
    );
    expect(document.querySelector("[data-aireq-version-status]")?.textContent).toContain(
      "历史版本",
    );
    expect(document.querySelector("[data-testid='document-restore-open']")).toBeNull();
    expect(document.querySelector("[data-testid='confirm-document-version']")).toBeNull();
  });

  it("read error offers a retry that reports continued failure, then success clears it", async () => {
    const gate = deferred<boolean>();
    const retryMaterial = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(true);
    const view = viewWith(
      {
        materials: [
          makeMaterial({
            content: undefined,
            error: "文件读取失败",
            valid: false,
            sha256: "sha-bad",
          }),
        ],
      },
      { documentVersion: { number: 4 } },
    );
    const { props } = setup({ view, retryMaterial });
    await flush(4);
    expect(document.querySelector("[role='alert']")?.textContent).toContain("文件读取失败");

    const retry = document.querySelector<HTMLButtonElement>("[data-testid='material-retry']");
    expect(retry).toBeTruthy();
    await click(retry as HTMLButtonElement);
    await flush(1);
    expect(retry?.disabled).toBe(true);
    expect(props.retryMaterial).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
      releaseId: "release-1",
      path: DOC_PATH,
      sha256: "sha-bad",
    });
    await act(async () => {
      gate.resolve(false);
    });
    await flush(3);
    expect(document.body.textContent).toContain("仍无法读取此文件。");

    const retryAgain = document.querySelector<HTMLButtonElement>("[data-testid='material-retry']");
    await click(retryAgain as HTMLButtonElement);
    await flush(3);
    expect(document.body.textContent).not.toContain("仍无法读取此文件。");
  });

  it("empty document body shows the empty-body status instead of a blank reader", async () => {
    setup({
      view: viewWith(
        { materials: [makeMaterial({ content: "   " })] },
        { documentVersion: { number: 1 } },
      ),
    });
    await flush(4);
    expect(document.body.textContent).toContain("文档没有正文。");
  });

  it("file path popover copies the full path and surfaces clipboard failure", async () => {
    const platform = makePlatform();
    setup({ platform });
    await flush(4);
    await click(buttonByLabel(document.body, "文件路径"));
    await flush(2);
    expect(document.querySelector("[data-testid='material-full-path']")?.textContent).toBe(
      DOC_PATH,
    );
    await click(buttonByLabel(document.body, "复制路径"));
    await flush(2);
    expect(platform.clipboard).toEqual([DOC_PATH]);
    expect(document.body.textContent).toContain("已复制");

    platform.fail = true;
    await click(buttonByLabel(document.body, "复制路径"));
    await flush(2);
    expect(document.body.textContent).toContain("复制失败，可手动选中复制。");
  });

  it("opening the restore comparison reports success back into the pane status line", async () => {
    const view = viewWith(
      {},
      {
        documentVersion: { number: 4 },
        documentHistory: [
          {
            number: 3,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
            materials: [makeMaterial({ sha256: "sha-v3", content: "旧版正文" })],
            srs: [],
          },
        ],
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "sess-1",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
        },
      },
    );
    const { props } = setup({ view });
    await flush(4);
    await click(
      document.querySelector("[data-testid='document-restore-open']") as HTMLButtonElement,
    );
    await flush(3);
    expect(document.querySelector("[data-testid='document-restore']")).not.toBeNull();

    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    await flush(2);
    await click(buttonByLabel(document.body, "确认恢复"));
    await flush(4);
    expect(props.restoreDocument).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("已恢复");
    expect(document.body.textContent).toContain("V3");
  });

  it("同一路径和摘要换成另一轮基线时关闭旧确认，不代替用户接受新目标", async () => {
    const snapshot = (baselineId: string) => viewWith({}, {
      documentVersion: { number: 4 },
      documentHistory: [{
        number: 3,
        confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
        materials: [makeMaterial({ sha256: "sha-v3", content: "旧版正文" })],
        srs: [],
      }],
      documentRestore: {
        baselineId, sessionId: "sess-1", capturedAt: "2026-11-12T08:00:00Z",
        files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
      },
    });
    const { props, rerender, source, pane } = setup({ view: snapshot("first") });
    await flush(4);
    await click(buttonByLabel(document.body, "对照旧版并恢复"));
    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
    rerender(withAIReq(source, pane(snapshot("next"))));
    await flush(3);
    expect(document.querySelector("[role='alertdialog']")).toBeNull();
    expect(document.querySelector("[data-testid='document-restore']")).toBeNull();
    expect(props.restoreDocument).not.toHaveBeenCalled();
    expect(buttonByLabel(document.body, "对照旧版并恢复")).toBeTruthy();
  });

  it("returns focus to the restore entry after closing the comparison panel", async () => {
    const view = viewWith(
      {},
      {
        documentVersion: { number: 4 },
        documentHistory: [
          {
            number: 3,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
            materials: [makeMaterial({ sha256: "sha-v3", content: "旧版正文" })],
            srs: [],
          },
        ],
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "sess-1",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
        },
      },
    );
    setup({ view });
    await flush(4);
    const trigger = document.querySelector<HTMLButtonElement>(
      "[data-testid='document-restore-open']",
    )!;
    trigger.focus();
    await click(trigger);
    await flush(3);
    const cancel = document.querySelector<HTMLButtonElement>("[data-testid='restore-cancel']")!;
    expect(document.activeElement).toBe(cancel);
    await click(cancel);
    expect(document.querySelector("[data-testid='document-restore']")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("does not steal focus moved away when a restore finishes", async () => {
    const pending = deferred<void>();
    const view = viewWith(
      {},
      {
        documentVersion: { number: 4 },
        documentHistory: [
          {
            number: 3,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
            materials: [makeMaterial({ sha256: "sha-v3", content: "旧版正文" })],
            srs: [],
          },
        ],
        documentRestore: {
          baselineId: "capture-a",
          sessionId: "sess-1",
          capturedAt: "2026-11-12T08:00:00Z",
          files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
        },
      },
    );
    const { props } = setup({ view });
    await flush(4);
    props.restoreDocument.mockReturnValue(pending.promise);
    await click(
      document.querySelector("[data-testid='document-restore-open']") as HTMLButtonElement,
    );
    await flush(3);
    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    await flush(2);
    await click(buttonByLabel(document.body, "确认恢复"));
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      act(() => elsewhere.focus());
      pending.resolve();
      await flush(4);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("inactive pane hides version switching and confirmation but keeps the body readable", async () => {
    const view = viewWith(
      {},
      {
        documentVersion: { number: 4 },
        documentHistory: [
          {
            number: 3,
            confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
            materials: [makeMaterial({ sha256: "sha-v3", content: "旧" })],
            srs: [],
          },
        ],
      },
    );
    setup({ view, active: false });
    await flush(4);
    expect(document.querySelector("[data-testid='material-document']")).not.toBeNull();
    expect(document.querySelector("[data-testid='document-version-select']")).toBeNull();
    expect(document.querySelector("[data-testid='confirm-document-version']")).toBeNull();
    expect(document.querySelector("[data-testid='material-menu']")).toBeNull();
  });

  it("material directory switch changes the displayed file", async () => {
    const view = viewWith(
      {
        materials: [
          makeMaterial(),
          makeMaterial({
            path: "docs/areq/IR001/SR-001/spec.md",
            sha256: "sha-spec",
            kind: "sr",
            srId: "SR-001",
            content: "规格正文",
          }),
        ],
        srs: [
          {
            id: "SR-001",
            projectId: "project-a",
            irId: "IR001",
            title: "导出记录 · 导出规格",
            documentPath: "docs/areq/IR001/SR-001/spec.md",
          },
        ],
      },
      { documentVersion: { number: 4 } },
    );
    setup({ view });
    await flush(4);
    const trigger = document.querySelector("[data-testid='material-menu']");
    expect(trigger).toBeTruthy();
    openSelect(trigger as Element);
    await flush(2);
    selectOption(document.body, "云龙原文");
    await flush(3);
    // Original tab opens through the side pane rather than swapping the body.
    expect(document.querySelector("[data-testid='material-document']")?.textContent).toContain(
      "导出完整记录。",
    );

    openSelect(trigger as Element);
    await flush(2);
    const options = [...document.querySelectorAll("[role='option']")].map((o) => o.textContent);
    const specOption = [...document.querySelectorAll("[role='option']")].find((o) =>
      o.textContent?.includes("SR 需求"),
    );
    expect(options.join("|")).toContain("SR");
    expect(specOption).toBeTruthy();
    selectOption(document.body, specOption?.textContent?.trim() ?? "");
    await flush(4);
    expect(document.querySelector("[data-testid='material-document']")?.textContent).toContain(
      "规格正文",
    );
  });
});
