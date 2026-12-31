// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqDetailScope } from "../../../packages/ui/src/aireq/side-pane/AIReqDetailScope.js";
import {
  Providers,
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeMaterial,
  makeSource,
  makeView,
  polyfillDom,
} from "./helpers.js";
import type {
  AIReqDocumentValidation,
  AIReqMaterialReadRequest,
  AIReqRestoreDocumentInput,
  AIReqWorkflowView,
} from "../../../packages/ui/src/aireq/contract.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

interface Detail {
  view: AIReqWorkflowView;
  validateVersion(): Promise<AIReqDocumentValidation>;
  confirmVersion(snapshot: string): Promise<AIReqDocumentValidation | undefined>;
  retryMaterial(request: AIReqMaterialReadRequest): Promise<boolean>;
  restoreDocument(input: AIReqRestoreDocumentInput): Promise<void>;
  reload(): Promise<void>;
}

function setup(
  source = makeSource(),
  options: { active?: boolean; releaseId?: string; irId?: string } = {},
) {
  const box: { detail?: Detail } = {};
  const tree = (active = options.active ?? true) => (
    <Providers source={source}>
      <AIReqDetailScope
        target={{ projectId: "project-a", irId: options.irId ?? "IR001" }}
        releaseId={options.releaseId ?? "release-1"}
        active={active}
      >
        {(detail) => {
          box.detail = detail;
          return <p data-testid="detail-view">revision-{detail.view.revision}</p>;
        }}
      </AIReqDetailScope>
    </Providers>
  );
  const view = render(tree());
  return { ...view, box, source, tree };
}

describe("AIReqDetailScope", () => {
  it("reads the whole project projection (no IR lock-in) and hands a live detail to children", async () => {
    const { box, source } = setup();
    await flush(3);
    expect(source.readWorkflow).toHaveBeenCalledWith({ projectId: "project-a" });
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-7");

    await act(async () => {
      await box.detail!.validateVersion();
    });
    expect(source.validateDocumentVersion).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
    });

    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    await act(async () => {
      await box.detail!.reload();
    });
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBe(readsBefore + 1);

    const restoreInput = {
      projectId: "project-a",
      irId: "IR001",
      path: "docs/areq/IR001/requirements.md",
      version: 3,
      baselineId: "capture-a",
      expected: "sha-current",
      operationId: "restore-draft",
    };
    await act(async () => {
      await box.detail!.restoreDocument(restoreInput);
    });
    expect(source.restoreDocument).toHaveBeenCalledWith(restoreInput);
  });

  it("does not read while inactive and shows the loading placeholder", async () => {
    const { source } = setup(makeSource(), { active: false });
    await flush(2);
    expect(source.readWorkflow).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("正在读取文档…");
  });

  it("subscription notifications refresh the projection and unmount unsubscribes", async () => {
    const { source, unmount } = setup();
    await flush(3);
    expect(source.subscribeListeners.size).toBe(1);
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ revision: 8 }));
    for (const listener of source.subscribeListeners) listener();
    await flush(3);
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBeGreaterThan(readsBefore);
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-8");
    unmount();
    expect(source.subscribeListeners.size).toBe(0);
  });

  it("a requirement missing from the projection surfaces the unavailable error with retry", async () => {
    const source = makeSource(makeView({ requirements: [] }));
    setup(source);
    await flush(3);
    expect(document.body.textContent).toContain("这条需求已不可用。");
    expect(document.querySelector("[data-testid='detail-view']")).toBeNull();

    vi.mocked(source.readWorkflow).mockResolvedValue(makeView());
    await click(buttonByLabel(document.body, "重新读取"));
    await flush(3);
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-7");
    expect(document.body.textContent).not.toContain("这条需求已不可用。");
  });

  it("read failure keeps the previous error visible and manual reload recovers", async () => {
    const source = makeSource();
    vi.mocked(source.readWorkflow).mockRejectedValue(new Error("down"));
    setup(source);
    await flush(3);
    expect(document.body.textContent).toContain("文档读取失败，请重试。");

    vi.mocked(source.readWorkflow).mockResolvedValue(makeView({ revision: 9 }));
    await click(buttonByLabel(document.body, "重新读取"));
    await flush(3);
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-9");
  });

  it("a slower earlier refresh cannot overwrite a newer subscription refresh", async () => {
    const source = makeSource();
    const gateA = deferred<AIReqWorkflowView>();
    const gateB = deferred<AIReqWorkflowView>();
    let calls = 0;
    vi.mocked(source.readWorkflow).mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? gateA.promise : gateB.promise;
    });
    setup(source);
    await flush(1);
    for (const listener of source.subscribeListeners) listener();
    gateB.resolve(makeView({ revision: 22 }));
    await flush(3);
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-22");
    gateA.resolve(makeView({ revision: 11 }));
    await flush(3);
    expect(document.querySelector("[data-testid='detail-view']")?.textContent).toBe("revision-22");
  });

  it("confirmVersion sends the command against the loaded revision then refreshes", async () => {
    const { box, source } = setup();
    await flush(3);
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    await act(async () => {
      await box.detail!.confirmVersion("snap-9");
    });
    expect(source.command).toHaveBeenCalledWith(
      { type: "confirmDocumentVersion", projectId: "project-a", irId: "IR001", snapshot: "snap-9" },
      { projectId: "project-a", irId: "IR001" },
      7,
    );
    await flush(2);
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it("confirmVersion returns the server validation when the receipt failed with one", async () => {
    const source = makeSource();
    const validation = {
      scope: "requirements" as const,
      files: [],
      snapshot: "snap-x",
      fileCount: 0,
      issues: [
        { kind: "missing" as const, path: "docs/areq/IR001/requirements.md", reason: "缺失" },
      ],
    };
    vi.mocked(source.command).mockResolvedValue({
      projectId: "project-a",
      irId: "IR001",
      receipt: {
        operationId: "r",
        type: "confirmDocumentVersion",
        status: "failed",
        startedAt: "",
        revision: 7,
        error: "校验未通过",
      },
      documentValidation: validation,
    });
    const { box } = setup(source);
    await flush(3);
    let result: unknown;
    await act(async () => {
      result = await box.detail!.confirmVersion("snap-x");
    });
    expect(result).toEqual(validation);
  });

  it("confirmVersion rethrows receipt failures after refreshing the projection", async () => {
    const source = makeSource();
    vi.mocked(source.command).mockResolvedValue({
      projectId: "project-a",
      irId: "IR001",
      receipt: {
        operationId: "r",
        type: "confirmDocumentVersion",
        status: "failed",
        startedAt: "",
        revision: 7,
        error: "版本已确认",
      },
    });
    const { box } = setup(source);
    await flush(3);
    const readsBefore = vi.mocked(source.readWorkflow).mock.calls.length;
    await expect(
      act(async () => {
        await box.detail!.confirmVersion("snap-9");
      }),
    ).rejects.toThrow("版本已确认");
    await flush(2);
    expect(vi.mocked(source.readWorkflow).mock.calls.length).toBeGreaterThan(readsBefore);
  });

  it("retryMaterial delegates by sha, rejects foreign targets, and reports content recovery without a sha", async () => {
    const { box, source } = setup();
    await flush(3);
    const request = {
      projectId: "project-a",
      irId: "IR001",
      releaseId: "release-1",
      path: "docs/areq/IR001/requirements.md",
      sha256: "sha-current",
    };
    let ok: boolean | undefined;
    await act(async () => {
      ok = await box.detail!.retryMaterial(request);
    });
    expect(ok).toBe(true);
    expect(source.retryMaterial).toHaveBeenCalledWith(request);

    await act(async () => {
      ok = await box.detail!.retryMaterial({ ...request, releaseId: "release-2" });
    });
    expect(ok).toBe(false);
    expect(source.retryMaterial).toHaveBeenCalledTimes(1);

    await act(async () => {
      ok = await box.detail!.retryMaterial({ ...request, sha256: "" });
    });
    expect(ok).toBe(true);

    vi.mocked(source.readWorkflow).mockResolvedValue(
      makeView({ materials: [makeMaterial({ content: "  " })] }),
    );
    await act(async () => {
      ok = await box.detail!.retryMaterial({ ...request, sha256: "" });
    });
    expect(ok).toBe(false);
  });
});
