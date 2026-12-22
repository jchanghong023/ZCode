// @vitest-environment jsdom
import { act, createElement, type ReactElement, type ReactNode, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { AIREQ_ROLE_ADMINISTRATOR } from "@zcode/services/aireq";
import { setEmployeeId } from "../../../packages/ui/src/aireq/identity.js";
import { AIReqDataSourceProvider } from "../../../packages/ui/src/aireq/data-source.js";
import { useProposalQuickEditFields } from "../../../packages/ui/src/aireq/proposals/useProposalQuickEditFields.js";
import { useProposalTablePreferences } from "../../../packages/ui/src/aireq/proposals/useProposalTablePreferences.js";
import {
  defaultProposalPreferences,
  type ProposalTablePreferences,
} from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import { flush, makeRequirement, makeSource, renderCapture } from "./helpers.js";

const prefs = (title: string): ProposalTablePreferences =>
  ({
    columns: [title as never],
    sort: { column: "date", direction: "descending" },
  }) as ProposalTablePreferences;

function withSource(source: ReturnType<typeof makeSource>) {
  return (children: ReactNode): ReactElement =>
    createElement(AIReqDataSourceProvider, { source, children });
}

beforeEach(() => {
  // employee-id singleton is module state; set once per file (valid account)
  try {
    setEmployeeId("s12345678");
  } catch {
    // already set by an earlier test in this file
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("useProposalTablePreferences", () => {
  it("uses defaults until ready, then commits the saved preferences", async () => {
    const source = makeSource();
    const saved = prefs("title");
    vi.mocked(source.readProposalTablePreferences).mockResolvedValue(saved);
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    expect(captured.box.current!.ready).toBe(false);
    expect(captured.box.current!.committed).toEqual(defaultProposalPreferences);
    await flush();
    expect(captured.box.current!.ready).toBe(true);
    expect(captured.box.current!.committed).toEqual(saved);
    expect(captured.box.current!.hasUnsavedDraft).toBe(false);
    captured.unmount();
  });

  it("migrates legacy local preferences for the permanently bound administrator", async () => {
    setEmployeeId(AIREQ_ROLE_ADMINISTRATOR);
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences).mockResolvedValue(null);
    const legacy: ProposalTablePreferences = {
      columns: ["title", "id", "release", "owner", "version"],
      sort: { column: "id", direction: "ascending" },
    };
    const key = `aireq.proposal-columns:${JSON.stringify([undefined, AIREQ_ROLE_ADMINISTRATOR])}`;
    localStorage.setItem(key, JSON.stringify(legacy));
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    await flush();
    expect(vi.mocked(source.saveProposalTablePreferences)).toHaveBeenCalledTimes(1);
    const savedArg = vi.mocked(source.saveProposalTablePreferences).mock.calls[0]![0];
    expect(savedArg.sort).toEqual(legacy.sort);
    expect(savedArg.autoFit).toBe(true);
    expect(captured.box.current!.committed).toEqual(savedArg);
    captured.unmount();
  });

  it("does not initialize a person's preferences from browser data owned only by their account", async () => {
    const source = makeSource();
    const key = `aireq.proposal-columns:${JSON.stringify([undefined, "s12345678"])}`;
    const legacy = JSON.stringify(prefs("release"));
    localStorage.setItem(key, legacy);
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    await flush();
    expect(captured.box.current).toMatchObject({ ready: true, committed: defaultProposalPreferences });
    expect(source.saveProposalTablePreferences).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBe(legacy);
    captured.unmount();
  });

  it("read failure surfaces a localized error and retry reloads", async () => {
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(prefs("id"));
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    await flush();
    expect(captured.box.current!.ready).toBe(false);
    expect(captured.box.current!.error).toBe("列配置读取失败。");
    captured.box.current!.retry();
    await flush();
    expect(captured.box.current!.error).toBeUndefined();
    expect(captured.box.current!.committed).toEqual(prefs("id"));
    captured.unmount();
  });

  it("read failure in english uses the english fallback", async () => {
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences).mockRejectedValue(new Error("boom"));
    const captured = renderCapture(() => useProposalTablePreferences(false), withSource(source));
    await flush();
    expect(captured.box.current!.error).toBe("Could not load columns.");
    captured.unmount();
  });

  it("failed save keeps committed config, retains draft, and retry saves the draft", async () => {
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences).mockResolvedValue(prefs("title"));
    vi.mocked(source.saveProposalTablePreferences)
      .mockRejectedValueOnce(new Error("readonly"))
      .mockImplementation(async (p) => p as ProposalTablePreferences);
    const captured = renderCapture(() => useProposalTablePreferences(false), withSource(source));
    await flush();
    captured.box.current!.save(prefs("id"));
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("title"));
    expect(captured.box.current!.preferences).toEqual(prefs("id"));
    expect(captured.box.current!.hasUnsavedDraft).toBe(true);
    expect(captured.box.current!.error).toBe("Column changes were not saved.");
    expect(captured.box.current!.saving).toBe(false);
    captured.box.current!.retry();
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("id"));
    expect(captured.box.current!.hasUnsavedDraft).toBe(false);
    expect(captured.box.current!.error).toBeUndefined();
    captured.unmount();
  });

  it("out-of-order save completions never roll committed config backwards", async () => {
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences).mockResolvedValue(prefs("title"));
    const gates = [
      Promise.withResolvers<ProposalTablePreferences>(),
      Promise.withResolvers<ProposalTablePreferences>(),
    ];
    let call = 0;
    vi.mocked(source.saveProposalTablePreferences).mockImplementation(async (p) => {
      const gate = gates[call++]!;
      await gate.promise;
      return p as ProposalTablePreferences;
    });
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    await flush();
    act(() => captured.box.current!.save(prefs("id")));
    act(() => captured.box.current!.save(prefs("owner")));
    expect(captured.box.current!.saving).toBe(true);
    // second (latest) save finishes first
    gates[1]!.resolve(prefs("owner"));
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("owner"));
    // first save finishes late: must not overwrite the newer committed value
    gates[0]!.resolve(prefs("id"));
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("owner"));
    expect(captured.box.current!.preferences).toEqual(prefs("owner"));
    expect(captured.box.current!.saving).toBe(false);
    captured.unmount();
  });

  it("later save failure does not clear an earlier committed save", async () => {
    const source = makeSource();
    vi.mocked(source.readProposalTablePreferences).mockResolvedValue(prefs("title"));
    vi.mocked(source.saveProposalTablePreferences)
      .mockResolvedValueOnce(prefs("id"))
      .mockRejectedValueOnce(new Error("no"));
    const captured = renderCapture(() => useProposalTablePreferences(true), withSource(source));
    await flush();
    captured.box.current!.save(prefs("id"));
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("id"));
    captured.box.current!.save(prefs("owner"));
    await flush();
    expect(captured.box.current!.committed).toEqual(prefs("id"));
    expect(captured.box.current!.preferences).toEqual(prefs("owner"));
    expect(captured.box.current!.error).toBe("列配置尚未保存。");
    captured.unmount();
  });
});

// --- quick edit fields ---

class FakeObserver {
  static instances: FakeObserver[] = [];
  callback: (entries: Array<{ isIntersecting: boolean }>) => void;
  disconnected = false;
  elements: unknown[] = [];
  constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    this.callback = cb;
    FakeObserver.instances.push(this);
  }
  observe(el: unknown) {
    this.elements.push(el);
  }
  disconnect() {
    this.disconnected = true;
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
  trigger(isIntersecting = true) {
    this.callback([{ isIntersecting }]);
  }
}

describe("useProposalQuickEditFields", () => {
  function setup(opts: {
    canEdit?: boolean;
    source?: ReturnType<typeof makeSource>;
    domain?: string;
  }) {
    FakeObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const source = opts.source ?? makeSource();
    const item = makeRequirement({
      cloudFields: opts.domain ? { domain: opts.domain } : undefined,
    });
    const row = document.createElement("tr");
    const rowRef: RefObject<HTMLTableRowElement | null> = { current: row };
    const captured = renderCapture(() =>
      useProposalQuickEditFields(source, item, opts.canEdit ?? true, rowRef),
    );
    return { source, item, rowRef, captured };
  }

  it("does not observe or read when editing is disabled or the row is missing", async () => {
    const disabled = setup({ canEdit: false });
    expect(FakeObserver.instances).toHaveLength(0);
    expect(disabled.captured.box.current!.editable).toBeUndefined();
    disabled.captured.unmount();

    const noRowSource = makeSource();
    const noRowRef: RefObject<HTMLTableRowElement | null> = { current: null };
    const captured = renderCapture(() =>
      useProposalQuickEditFields(noRowSource, makeRequirement(), true, noRowRef),
    );
    expect(FakeObserver.instances).toHaveLength(0);
    captured.unmount();
  });

  it("reads fields once the row intersects and ignores non-intersecting entries", async () => {
    const { source, captured } = setup({});
    const fields = [
      { field: "name", label: "标题", type: "text", required: true, options: [], value: "x" },
    ];
    vi.mocked(source.readRequirementEditFields).mockResolvedValue(fields as never);
    const observer = FakeObserver.instances[0]!;
    observer.trigger(false);
    await flush();
    expect(source.readRequirementEditFields).not.toHaveBeenCalled();
    observer.trigger(true);
    await flush();
    expect(source.readRequirementEditFields).toHaveBeenCalledWith({
      projectId: "project-a",
      irId: "IR001",
    });
    expect(captured.box.current!.editable).toEqual(new Set(["name"]));
    expect(captured.box.current!.metadataReadFailed).toBe(false);
    expect(observer.disconnected).toBe(true);
    captured.unmount();
  });

  it("rememberFields primes quick edit without a read; a later slow failure cannot clobber it", async () => {
    const { source, captured } = setup({});
    act(() =>
      captured.box.current!.rememberFields([
        { field: "owner", label: "负责人", type: null, required: false, options: [], value: "" },
      ]),
    );
    expect(captured.box.current!.editable).toEqual(new Set(["owner"]));
    vi.mocked(source.readRequirementEditFields).mockRejectedValue(new Error("slow"));
    FakeObserver.instances[0]!.trigger(true);
    await flush();
    expect(captured.box.current!.editable).toEqual(new Set(["owner"]));
    expect(captured.box.current!.metadataReadFailed).toBe(false);
    captured.unmount();
  });

  it("read failure without primed fields marks metadataReadFailed; retry re-reads", async () => {
    const { source, captured } = setup({});
    vi.mocked(source.readRequirementEditFields)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([
        { field: "name", label: "标题", type: null, required: false, options: [], value: "" },
      ] as never);
    FakeObserver.instances[0]!.trigger(true);
    await flush();
    expect(captured.box.current!.metadataReadFailed).toBe(true);
    expect(captured.box.current!.editable).toBeUndefined();
    captured.box.current!.retryMetadata();
    await flush();
    // retry creates a fresh observer that must intersect again
    const retryObserver = FakeObserver.instances.at(-1)!;
    expect(retryObserver).not.toBe(FakeObserver.instances[0]);
    retryObserver.trigger(true);
    await flush();
    expect(captured.box.current!.editable).toEqual(new Set(["name"]));
    expect(captured.box.current!.metadataReadFailed).toBe(false);
    captured.unmount();
  });

  it("unmount disconnects the observer and drops late reads", async () => {
    const gate = Promise.withResolvers<never[]>();
    const { source, captured } = setup({});
    vi.mocked(source.readRequirementEditFields).mockReturnValue(gate.promise);
    const observer = FakeObserver.instances[0]!;
    observer.trigger(true);
    captured.unmount();
    expect(observer.disconnected).toBe(true);
    gate.resolve([]);
    await flush();
    expect(source.readRequirementEditFields).toHaveBeenCalledTimes(1);
  });
});
