import { describe, expect, it, vi } from "bun:test";
import {
  buildSearchFields,
  filterAndRankSearchItems,
  normalizeSearchQuery,
} from "../../../packages/ui/src/app-shell/sidePaneTabSearch.js";
import { workflowRunQuestionWaitedLabel } from "../../../packages/ui/src/app-shell/workflowRunQuestions.js";
import { throttleReasonLabel } from "../../../packages/ui/src/app-shell/workflowRunThrottle.js";

describe("side pane tab search", () => {
  const item = (id: string, title: string, hint: string, typeLabel: string) => ({
    id,
    searchFields: buildSearchFields(title, hint, typeLabel),
  });

  it("normalizes fields (trim + case) and splits the query into terms", () => {
    const fields = buildSearchFields("  Report ", "Draft.PDF", "Document");
    expect(fields).toMatchObject({
      title: "report",
      hint: "draft.pdf",
      typeLabel: "document",
    });
    expect(fields.all).toContain("report");
    expect(fields.all).toContain("draft.pdf");
    expect(fields.all).toContain("document");
    expect(normalizeSearchQuery("  Alpha\tBETA  gamma ")).toEqual(["alpha", "beta", "gamma"]);
    expect(normalizeSearchQuery("   ")).toEqual([]);
    expect(normalizeSearchQuery("")).toEqual([]);
  });

  it("returns the same list untouched for an empty query", () => {
    const items = [item("a", "Alpha", "", "Doc")];
    expect(filterAndRankSearchItems(items, [])).toBe(items);
  });

  it("ranks title-prefix above word-prefix above substring above hint above type label", () => {
    const items = [
      item("type-only", "Untitled", "notes", "Report"),
      item("hint-only", "Untitled", "the report file", "Doc"),
      item("substring", "Preport", "notes", "Doc"),
      item("word-prefix", "Monthly report", "notes", "Doc"),
      item("title-prefix", "Report builder", "notes", "Doc"),
    ];
    const ranked = filterAndRankSearchItems(items, ["rep"]);
    expect(ranked.map((entry) => entry.id)).toEqual([
      "title-prefix",
      "word-prefix",
      "substring",
      "hint-only",
      "type-only",
    ]);
    // 输入数组不被原地排序污染。
    expect(items.map((entry) => entry.id)).toEqual([
      "type-only",
      "hint-only",
      "substring",
      "word-prefix",
      "title-prefix",
    ]);
  });

  it("word-prefix matches after path separators, and ties keep the original order", () => {
    const items = [
      item("first", "Weekly report", "", ""),
      item("second", "Daily report", "", ""),
      item("path", "notes/reporter", "", ""),
    ];
    expect(
      filterAndRankSearchItems(items, normalizeSearchQuery("rep")).map((entry) => entry.id),
    ).toEqual(["first", "second", "path"]);
  });

  it("requires every query term somewhere in the combined fields, and excludes non-matches", () => {
    const items = [
      item("both-fields", "Alpha", "beta notes", "Doc"),
      item("title-only", "Alpha beta", "notes", "Doc"),
      item("missing-term", "Alpha", "gamma", "Doc"),
    ];
    expect(filterAndRankSearchItems(items, ["alpha", "beta"]).map((entry) => entry.id)).toEqual([
      "title-only",
      "both-fields",
    ]);
    expect(filterAndRankSearchItems(items, ["alpha", "omega"])).toEqual([]);
  });
});

describe("workflowRunQuestionWaitedLabel", () => {
  const formatMessage = vi.fn((descriptor: { id: string }, values?: Record<string, string>) =>
    values ? `${descriptor.id}(${values.count})` : descriptor.id,
  );

  const NOW = 1_700_000_000_000;

  it("renders nothing (and asks nothing) when askedAt is missing or non-finite", () => {
    formatMessage.mockClear();
    expect(workflowRunQuestionWaitedLabel(undefined, NOW, formatMessage)).toBeUndefined();
    expect(workflowRunQuestionWaitedLabel(Number.NaN, NOW, formatMessage)).toBeUndefined();
    expect(
      workflowRunQuestionWaitedLabel(Number.POSITIVE_INFINITY, NOW, formatMessage),
    ).toBeUndefined();
    expect(formatMessage).not.toHaveBeenCalled();
  });

  it("clamps clock-skewed future timestamps to just-now instead of a negative duration", () => {
    expect(workflowRunQuestionWaitedLabel(NOW + 60_000, NOW, formatMessage)).toBe(
      "sidePane.time.justNow",
    );
    expect(workflowRunQuestionWaitedLabel(NOW, NOW, formatMessage)).toBe("sidePane.time.justNow");
  });

  it("steps through minutes, hours and days at exact boundaries without an upper jump", () => {
    const label = (elapsedMs: number) =>
      workflowRunQuestionWaitedLabel(NOW - elapsedMs, NOW, formatMessage);
    expect(label(59_999)).toBe("sidePane.time.justNow");
    expect(label(60_000)).toBe("sidePane.time.minutesAgo(1)");
    expect(label(59 * 60_000)).toBe("sidePane.time.minutesAgo(59)");
    expect(label(60 * 60_000)).toBe("sidePane.time.hoursAgo(1)");
    expect(label(23 * 3_600_000)).toBe("sidePane.time.hoursAgo(23)");
    expect(label(24 * 3_600_000)).toBe("sidePane.time.daysAgo(1)");
    expect(label(49 * 3_600_000)).toBe("sidePane.time.daysAgo(2)");
    expect(label(400 * 24 * 3_600_000)).toBe("sidePane.time.daysAgo(400)");
  });
});

describe("throttleReasonLabel", () => {
  const formatMessage = vi.fn((descriptor: { id: string }) => descriptor.id);

  it("maps each known reason to its label key", () => {
    expect(throttleReasonLabel("rate_limited", formatMessage)).toBe(
      "chat.toolCall.workflow.run.throttle.reason.rateLimited",
    );
    expect(throttleReasonLabel("provider_overloaded", formatMessage)).toBe(
      "chat.toolCall.workflow.run.throttle.reason.overloaded",
    );
    expect(throttleReasonLabel("offpeak_queued", formatMessage)).toBe(
      "chat.toolCall.workflow.run.throttle.reason.offpeak",
    );
  });

  it("collapses every transient failure class onto the transient label", () => {
    for (const reason of [
      "server_error",
      "network_error",
      "timeout",
      "stream_idle_timeout",
      "stale_connection",
      "proxy_error",
    ]) {
      expect(throttleReasonLabel(reason, formatMessage)).toBe(
        "chat.toolCall.workflow.run.throttle.reason.transient",
      );
    }
  });

  it("shows unknown reasons verbatim (case-sensitively) instead of hiding them", () => {
    expect(throttleReasonLabel("some_future_reason", formatMessage)).toBe("some_future_reason");
    expect(throttleReasonLabel("Rate_Limited", formatMessage)).toBe("Rate_Limited");
    expect(throttleReasonLabel("", formatMessage)).toBe("");
  });
});
