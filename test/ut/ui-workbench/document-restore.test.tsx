// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqDocumentRestore } from "../../../packages/ui/src/aireq/documents/AIReqDocumentRestore.js";
import type { AIReqRestoreDocumentInput } from "../../../packages/ui/src/aireq/contract.js";
import {
  Providers,
  buttonByLabel,
  click,
  flush,
  initEmployee,
  makeMaterial,
  makeRequirement,
  makeSource,
  openSelect,
  polyfillDom,
  selectOption,
} from "./helpers.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

const PATH = "docs/areq/IR001/requirements.md";

function setup(
  options: {
    currentSha?: string;
    baselineSha?: string;
    canRestore?: boolean;
    restoreDocument?: (input: AIReqRestoreDocumentInput) => Promise<void>;
    historyContents?: [number, string][];
  } = {},
) {
  const historyContents = options.historyContents ?? [
    [2, "a\nx\nc\nd"],
    [3, "a\nb\nc"],
  ];
  const group = makeRequirement({
    documentHistory: historyContents.map(([number, content]) => ({
      number,
      confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-10T08:00:00Z" },
      materials: [makeMaterial({ path: PATH, sha256: `sha-v${number}`, content })],
      srs: [],
    })),
  });
  const current = makeMaterial({
    path: PATH,
    sha256: options.currentSha ?? "sha-cur",
    content: "a\nb\nc",
  });
  const baselineFile = { path: PATH, sha256: options.baselineSha ?? "sha-cur", size: 5 };
  const baseline = {
    baselineId: "capture-a",
    sessionId: "sess-1",
    capturedAt: "2026-11-12T08:00:00Z",
    files: [baselineFile],
  };
  const restoreDocument = options.restoreDocument ?? vi.fn(async () => undefined);
  const reload = vi.fn(async () => undefined);
  const onClose = vi.fn();
  const onRestored = vi.fn();
  const source = makeSource();
  const tree = (cur = current) => (
    <Providers source={source}>
      <AIReqDocumentRestore
        group={group}
        path={PATH}
        current={cur}
        baseline={baseline}
        baselineFile={baselineFile}
        canRestore={options.canRestore ?? true}
        restoreDocument={restoreDocument}
        reload={reload}
        onClose={onClose}
        onRestored={onRestored}
      />
    </Providers>
  );
  const view = render(tree());
  return { ...view, restoreDocument, reload, onClose, onRestored, tree, current };
}

describe("AIReqDocumentRestore", () => {
  it("defaults to the newest historical version, shows the line diff, and focuses cancel", async () => {
    setup();
    await flush(2);
    expect(document.querySelector("[data-testid='restore-target']")?.textContent).toContain(
      "旧版 V3",
    );
    expect(document.querySelector("[data-testid='restore-historical']")?.textContent).toContain(
      "b",
    );
    const cancel = document.querySelector<HTMLButtonElement>("[data-testid='restore-cancel']");
    expect(document.activeElement).toBe(cancel);
  });

  it("switching versions recomputes the added/removed line counts", async () => {
    setup();
    await flush(2);
    const trigger = document.querySelector("[data-testid='restore-version-select']");
    expect(trigger).toBeTruthy();
    openSelect(trigger as Element);
    await flush(2);
    selectOption(document.body, "V2 · 已定版");
    await flush(3);
    expect(document.querySelector("[data-testid='restore-target']")?.textContent).toContain(
      "旧版 V2",
    );
    const diff = document.querySelector("[data-testid='document-restore']")?.textContent ?? "";
    expect(diff).toContain("+2");
    expect(diff).toContain("-1");
    expect(document.querySelector("[data-testid='restore-historical']")?.textContent).toContain(
      "x",
    );
  });

  it("confirming restore submits the captured baseline sha with a fresh operation id, then reloads", async () => {
    const s = setup();
    await flush(2);
    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    await flush(2);
    expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
    await click(buttonByLabel(document.body, "确认恢复"));
    await flush(4);
    expect(s.restoreDocument).toHaveBeenCalledTimes(1);
    const input = vi.mocked(s.restoreDocument).mock.calls[0]?.[0];
    expect(input).toMatchObject({
      projectId: "project-a",
      irId: "IR001",
      version: 3,
      path: PATH,
      baselineId: "capture-a",
      expected: "sha-cur",
    });
    expect(input?.operationId).toMatch(/^[a-f\d-]{36}$/i);
    expect(s.onRestored).toHaveBeenCalledWith(3);
    expect(s.onClose).toHaveBeenCalledTimes(1);
    expect(s.reload).toHaveBeenCalledTimes(1);
    // Settlement order: announce, close, then reload.
    const order = [
      vi.mocked(s.onRestored).mock.invocationCallOrder[0] ?? 0,
      vi.mocked(s.onClose).mock.invocationCallOrder[0] ?? 0,
      vi.mocked(s.reload).mock.invocationCallOrder[0] ?? 0,
    ];
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
  });

  it("cancelling the confirmation dialog leaves the restore panel untouched", async () => {
    const s = setup();
    await flush(2);
    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    await flush(2);
    await click(buttonByLabel(document.body, "取消"));
    await flush(2);
    expect(s.restoreDocument).not.toHaveBeenCalled();
    expect(document.querySelector("[data-testid='document-restore']")).not.toBeNull();
    expect(document.querySelector("[data-testid='restore-submit']")).not.toBeNull();
  });

  it("a rejected restore shows the failure, still reloads, and re-enables retry", async () => {
    const restoreDocument = vi.fn(async () => {
      throw new Error("rejected-by-server");
    });
    const s = setup({ restoreDocument });
    await flush(2);
    await click(document.querySelector("[data-testid='restore-submit']") as HTMLButtonElement);
    await flush(2);
    await click(buttonByLabel(document.body, "确认恢复"));
    await flush(4);
    expect(document.body.textContent).toContain("恢复被拒绝，请重新核对。");
    expect(s.reload).toHaveBeenCalledTimes(1);
    expect(s.onClose).not.toHaveBeenCalled();
    expect(s.onRestored).not.toHaveBeenCalled();
    const submit = document.querySelector<HTMLButtonElement>("[data-testid='restore-submit']");
    expect(submit?.disabled).toBe(false);
  });

  it("blocks restore when the file moved past the captured baseline", async () => {
    setup({ baselineSha: "sha-old" });
    await flush(2);
    expect(document.body.textContent).toContain("文件已有后续修改，请重新核对。");
    const submit = document.querySelector<HTMLButtonElement>("[data-testid='restore-submit']");
    expect(submit?.disabled).toBe(true);
  });

  it("blocks restore without permission and explains why", async () => {
    setup({ canRestore: false });
    await flush(2);
    expect(document.body.textContent).toContain("你没有恢复此文件的权限。");
    const submit = document.querySelector<HTMLButtonElement>("[data-testid='restore-submit']");
    expect(submit?.disabled).toBe(true);
  });

  it("with no historical content for the path there is nothing to restore", async () => {
    setup({ historyContents: [[2, "   "]] });
    await flush(2);
    expect(document.querySelector("[data-testid='restore-historical']")?.textContent).toContain(
      "所选版本没有此文件的正文。",
    );
    const submit = document.querySelector<HTMLButtonElement>("[data-testid='restore-submit']");
    expect(submit?.disabled).toBe(true);
    await click(document.querySelector("[data-testid='restore-cancel']") as HTMLButtonElement);
    expect(document.querySelector("[data-testid='document-restore']")).not.toBeNull();
  });

  it("cancel closes the panel through the owner callback", async () => {
    const s = setup();
    await flush(2);
    await click(document.querySelector("[data-testid='restore-cancel']") as HTMLButtonElement);
    expect(s.onClose).toHaveBeenCalledTimes(1);
  });
});
