// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { render } from "../support/render.js";
import { AIReqDocumentConfirmation } from "../../../packages/ui/src/aireq/documents/AIReqDocumentConfirmation.js";
import type {
  AIReqDocumentValidation,
  AIReqMaterialView,
  AIReqRequirementGroup,
} from "../../../packages/ui/src/aireq/contract.js";
import {
  Providers,
  buttonByLabel,
  click,
  deferred,
  flush,
  initEmployee,
  makeMaterial,
  makeRequirement,
  makeSource,
  polyfillDom,
} from "./helpers.js";

polyfillDom();
initEmployee();

afterEach(() => {
  vi.restoreAllMocks();
});

const DOC_PATH = "docs/areq/IR001/requirements.md";
const SPEC_PATH = "docs/areq/IR001/SR-001/spec.md";

function groupWith(overrides: Partial<AIReqRequirementGroup> = {}): AIReqRequirementGroup {
  return makeRequirement({
    documentVersion: { number: 4 },
    sessions: [
      { projectId: "project-a", irId: "IR001", sessionId: "sess-req", phase: "requirements" },
      { projectId: "project-a", irId: "IR001", sessionId: "sess-sol", phase: "solution" },
    ],
    ...overrides,
  });
}

function passingValidation(
  overrides: Partial<AIReqDocumentValidation> = {},
): AIReqDocumentValidation {
  return {
    scope: "requirements",
    files: [{ path: DOC_PATH, sha256: "sha-current", size: 12 }],
    version: 4,
    snapshot: "snapshot-4",
    fileCount: 1,
    issues: [],
    ...overrides,
  };
}

function setup(
  options: {
    group?: AIReqRequirementGroup;
    requiresBasis?: boolean;
    materials?: AIReqMaterialView[];
    validateVersion?: () => Promise<AIReqDocumentValidation>;
    confirmVersion?: (snapshot: string) => Promise<AIReqDocumentValidation | undefined>;
  } = {},
) {
  const group = options.group ?? groupWith();
  const materials = options.materials ?? [makeMaterial()];
  const validateVersion = options.validateVersion ?? vi.fn(async () => passingValidation());
  const confirmVersion = options.confirmVersion ?? vi.fn(async () => passingValidation());
  const focusVersion = vi.fn();
  const readFile = vi.fn();
  const openRepairAgent = vi.fn();
  const reload = vi.fn(async () => undefined);
  const source = makeSource();
  const tree = (g = group, mats = materials) => (
    <Providers source={source}>
      <AIReqDocumentConfirmation
        group={g}
        requiresBasis={options.requiresBasis}
        materials={mats}
        srName={(id) => (id === "SR-001" ? "导出规格" : undefined)}
        validateVersion={validateVersion}
        reload={reload}
        confirmVersion={confirmVersion}
        focusVersion={focusVersion}
        readFile={readFile}
        openRepairAgent={openRepairAgent}
      />
    </Providers>
  );
  const view = render(tree());
  return {
    ...view,
    validateVersion,
    reload,
    confirmVersion,
    focusVersion,
    readFile,
    openRepairAgent,
    rerenderGroup: (g: AIReqRequirementGroup) => view.rerender(tree(g)),
    rerenderMaterials: (mats: typeof materials) => view.rerender(tree(group, mats)),
    tree,
  };
}

describe("AIReqDocumentConfirmation", () => {
  it("checks, lists the manifest, then confirms with the validated snapshot", async () => {
    const s = setup();
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    expect(s.validateVersion).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("需求 V4 · 1 个文件");
    expect(document.body.textContent).toContain("本次定版文件");

    await click(buttonByLabel(document.body, "确认需求 V4 定版（1 个文件）"));
    await flush(3);
    expect(s.confirmVersion).toHaveBeenCalledWith("snapshot-4");
  });

  it("shows the confirmer identity from the checked version after the group confirms", async () => {
    const s = setup();
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    s.rerenderGroup(
      groupWith({
        documentVersion: {
          number: 4,
          confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-12T08:00:00Z" },
        },
      }),
    );
    await flush(2);
    expect(document.body.textContent).toContain("V4 · 已定版");
    expect(document.body.textContent).toContain("确认人");
    expect(document.body.textContent).toContain("87654321");
    expect(document.body.textContent).not.toContain("s87654321");
    expect(document.querySelector("[data-testid='confirm-document-version']")).toBeNull();
    await click(buttonByLabel(document.body, "关闭"));
    await flush(2);
    expect(s.focusVersion).toHaveBeenCalled();
  });

  it("renders nothing for an already-confirmed group before any check", async () => {
    setup({
      group: groupWith({
        documentVersion: {
          number: 4,
          confirmation: { employeeId: "s87654321", confirmedAt: "2026-11-12T08:00:00Z" },
        },
      }),
    });
    await flush(1);
    expect(document.querySelector("[data-testid='confirm-document-version']")).toBeNull();
    expect(document.body.textContent).not.toContain("检查定版条件");
  });

  it("a validate failure alerts, offers recheck, and dismissing restores the trigger", async () => {
    const validateVersion = vi.fn(async () => {
      throw new Error("boom");
    });
    setup({ validateVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    expect(document.body.textContent).toContain("操作未完成，请重新检查。");
    expect(document.querySelector("[role='alert']")).not.toBeNull();

    await click(buttonByLabel(document.body, "重新检查"));
    await flush(3);
    expect(validateVersion).toHaveBeenCalledTimes(2);

    await click(buttonByLabel(document.body, "取消"));
    await flush(3);
    expect(document.body.textContent).not.toContain("操作未完成");
    expect(buttonByLabel(document.body, "检查定版条件")).toBeTruthy();
  });

  it("busy check is single-flight and the trigger shows progress text", async () => {
    const gate = deferred<AIReqDocumentValidation>();
    const validateVersion = vi.fn(() => gate.promise);
    setup({ validateVersion });
    const trigger = buttonByLabel(document.body, "检查定版条件");
    await click(trigger);
    await flush(1);
    expect(trigger.textContent).toContain("正在检查…");
    expect(trigger.disabled).toBe(true);
    await click(trigger);
    expect(validateVersion).toHaveBeenCalledTimes(1);
    gate.resolve(passingValidation());
    await flush(3);
    expect(document.body.textContent).toContain("需求 V4 · 1 个文件");
  });

  it("lists missing and invalid issues, reads invalid files, and routes repair by phase", async () => {
    const validateVersion = vi.fn(async () =>
      passingValidation({
        issues: [
          { kind: "missing", path: SPEC_PATH, reason: "文件不存在" },
          { kind: "invalid", path: DOC_PATH, reason: "标题缺失" },
        ],
      }),
    );
    const s = setup({ validateVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    const issues = document.querySelector("[data-testid='document-validation-issues']");
    expect(issues?.textContent).toContain("缺失文件 · 1");
    expect(issues?.textContent).toContain("不合法的文件 · 1");
    expect(issues?.textContent).toContain("文件不存在");
    expect(issues?.textContent).toContain("标题缺失");
    // No confirm action while issues remain; recheck is offered instead.
    expect(document.body.textContent).not.toContain("确认需求 V4 定版");

    // The invalid file name is a button that opens it in the reader.
    if (!(issues instanceof HTMLElement)) throw new Error("validation issue list not rendered");
    expect(issues.querySelectorAll("li button")).toHaveLength(1);
    await click(buttonByLabel(issues, "业务需求"));
    expect(s.readFile).toHaveBeenCalledWith(DOC_PATH);

    await click(buttonByLabel(document.body, "前往需求 Agent"));
    expect(s.openRepairAgent).toHaveBeenCalledWith("requirements");
    await flush(2);
    expect(document.querySelector("[data-testid='document-validation-issues']")).toBeNull();
    expect(buttonByLabel(document.body, "检查定版条件")).toBeTruthy();
  });

  it("manifest file click reads that file and collapses the manifest", async () => {
    const s = setup();
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    const details = document.querySelector("details");
    const summary = details?.querySelector("summary");
    if (!details || !summary) throw new Error("version manifest not rendered");
    await click(summary);
    expect(details.open).toBe(true);
    await click(buttonByLabel(details, "业务需求"));
    expect(s.readFile).toHaveBeenCalledWith(DOC_PATH);
    expect(details.open).toBe(false);
  });

  it("detects a changed projection after check and forces a recheck before confirming", async () => {
    const s = setup();
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    expect(document.body.textContent).toContain("确认需求 V4 定版");

    s.rerenderMaterials([makeMaterial({ sha256: "sha-changed" })]);
    await flush(2);
    expect(document.body.textContent).toContain("文档已变化，请重新检查。");
    expect(document.body.textContent).not.toContain("确认需求 V4 定版（1 个文件）");
    expect(buttonByLabel(document.body, "重新检查")).toBeTruthy();

    await click(buttonByLabel(document.body, "重新检查"));
    await flush(3);
    expect(s.validateVersion).toHaveBeenCalledTimes(2);
    expect(s.reload).toHaveBeenCalledTimes(1);
  });

  it("discards a late preflight after a same-file basis change, even after acknowledging the new basis", async () => {
    const first = deferred<AIReqDocumentValidation>();
    const oldPreflight = passingValidation({ scope: "solution", snapshot: "old" });
    const newPreflight = passingValidation({ scope: "solution", snapshot: "new" });
    const validateVersion = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(newPreflight);
    const oldBasis = { id: "basis-v2", version: 2, landed: true, requiresAcknowledgement: false };
    const newerBasis = { ...oldBasis, id: "basis-v3", version: 3, requiresAcknowledgement: true };
    const s = setup({ group: groupWith({ basis: oldBasis }), requiresBasis: true, validateVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    s.rerenderGroup(groupWith({ basis: newerBasis }));
    first.resolve(oldPreflight);
    await flush(3);

    expect(document.body.textContent).toContain("本次检查已失效");
    expect(document.body.textContent).not.toContain("确认方案 V4 定版");
    expect([...document.querySelectorAll("button")].some((button) => button.textContent === "重新检查")).toBe(false);
    s.rerenderGroup(groupWith({ basis: { ...newerBasis, requiresAcknowledgement: false } }));
    await flush(2);
    expect(document.body.textContent).not.toContain("确认方案 V4 定版");
    await click(buttonByLabel(document.body, "重新检查"));
    await click(buttonByLabel(document.body, "确认方案 V4 定版（1 个文件）"));
    expect(s.confirmVersion).toHaveBeenCalledExactlyOnceWith("new");
  });

  it("confirm returning no validation hands focus back to the version toolbar", async () => {
    const s = setup({ confirmVersion: vi.fn(async () => undefined) });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    await click(buttonByLabel(document.body, "确认需求 V4 定版（1 个文件）"));
    await flush(3);
    expect(s.focusVersion).toHaveBeenCalled();
    expect(buttonByLabel(document.body, "检查定版条件")).toBeTruthy();
  });

  it("focuses cancel when a recheck passes instead of leaving focus on the confirm action", async () => {
    const pending = deferred<AIReqDocumentValidation>();
    const validateVersion = vi.fn()
      .mockResolvedValueOnce(
        passingValidation({
          issues: [{ kind: "missing", path: SPEC_PATH, reason: "文件不存在" }],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    setup({ validateVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    const recheck = buttonByLabel(document.body, "重新检查");
    act(() => recheck.focus());
    await click(recheck);
    pending.resolve(passingValidation());
    await flush(3);
    expect(buttonByLabel(document.body, "确认需求 V4 定版（1 个文件）")).toBeTruthy();
    expect(document.activeElement).toBe(buttonByLabel(document.body, "取消"));
  });

  it("does not steal focus moved away while a recheck is in flight", async () => {
    const pending = deferred<AIReqDocumentValidation>();
    const validateVersion = vi.fn()
      .mockResolvedValueOnce(
        passingValidation({
          issues: [{ kind: "missing", path: SPEC_PATH, reason: "文件不存在" }],
        }),
      )
      .mockReturnValueOnce(pending.promise);
    setup({ validateVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    const recheck = buttonByLabel(document.body, "重新检查");
    act(() => recheck.focus());
    await click(recheck);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      act(() => elsewhere.focus());
      pending.resolve(passingValidation());
      await flush(3);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("ignores a second dismiss-triggered check while a confirm is in flight", async () => {
    const gate = deferred<AIReqDocumentValidation | undefined>();
    const confirmVersion = vi.fn(() => gate.promise);
    const s = setup({ confirmVersion });
    await click(buttonByLabel(document.body, "检查定版条件"));
    await flush(3);
    const confirmButton = buttonByLabel(document.body, "确认需求 V4 定版（1 个文件）");
    await click(confirmButton);
    await flush(1);
    expect(confirmButton.textContent).toContain("正在定版…");
    await click(confirmButton);
    expect(confirmVersion).toHaveBeenCalledTimes(1);
    gate.resolve(passingValidation());
    await flush(3);
    expect(s.confirmVersion).toHaveBeenCalledTimes(1);
  });
});
