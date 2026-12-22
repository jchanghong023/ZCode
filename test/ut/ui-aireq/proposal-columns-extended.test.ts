import { afterEach, describe, expect, it, vi } from "bun:test";
import {
  compareProposalValues,
  formatProposalDwellTime,
  isFilterableProposalColumn,
  proposalColumnValue,
  proposalDate,
  proposalDwellTime,
  proposalFilterLabel,
  proposalFilterValues,
  proposalPerson,
  proposalProcessLabel,
  readLegacyProposalPreferences,
} from "../../../packages/ui/src/aireq/proposals/proposalColumns.js";
import { makeRequirement } from "./helpers.js";

const titles = new Map([["r1", "发布一"]]);
const now = Date.parse("2026-11-13T00:00:00Z");

describe("proposalDate parsing", () => {
  it("treats naive datetimes as Beijing time regardless of host zone", () => {
    expect(proposalDate("2026-11-12T10:00:00")).toBe(Date.parse("2026-11-12T10:00:00+08:00"));
    expect(proposalDate("2026-11-12 10:00")).toBe(Date.parse("2026-11-12T10:00:00+08:00"));
    expect(proposalDate("2026-11-12 10:00:05.5")).toBe(Date.parse("2026-11-12T10:00:05.5+08:00"));
    expect(proposalDate("2026/1/2 3:04:05")).toBe(Date.parse("2026-01-02T03:04:05+08:00"));
    expect(proposalDate("2026-11-12")).toBe(Date.parse("2026-11-12T00:00:00+08:00"));
  });

  it("keeps zoned values as-is", () => {
    expect(proposalDate("2026-11-12T00:00:00Z")).toBe(Date.parse("2026-11-12T00:00:00Z"));
    expect(proposalDate("2026-11-12T00:00:00+08:00")).toBe(Date.parse("2026-11-12T00:00:00+08:00"));
    expect(proposalDate("  2026-11-12T00:00:00Z  ")).toBe(Date.parse("2026-11-12T00:00:00Z"));
  });

  it("returns undefined for non-strings and unparseable text", () => {
    for (const bad of [undefined, null, 42, {}, [], "", "not-a-date", "2026-13-40"]) {
      expect(proposalDate(bad)).toBeUndefined();
    }
  });
});

describe("proposalDwellTime + format", () => {
  it("uses createdAt while initial, then the stage-entry cloud field", () => {
    const created = "2026-11-10T00:00:00Z";
    expect(proposalDwellTime(makeRequirement({ process: "初始", createdAt: created }), now)).toBe(
      now - Date.parse(created),
    );
    // 分析 stage starts at turnAnalysisTime in Beijing naive time
    const analyzing = makeRequirement({
      process: "分析",
      createdAt: created,
      cloudFields: { turnAnalysisTime: "2026-11-11 00:00:00" },
    });
    expect(proposalDwellTime(analyzing, now)).toBe(now - Date.parse("2026-11-11T00:00:00+08:00"));
    const developing = makeRequirement({
      process: "开发",
      cloudFields: { completedAnalysisTime: "2026-11-12T00:00:00Z" },
    });
    expect(proposalDwellTime(developing, now)).toBe(now - Date.parse("2026-11-12T00:00:00Z"));
    const testing = makeRequirement({
      process: "测试",
      cloudFields: { turnTestTime: "2026-11-12T12:00:00Z" },
    });
    expect(proposalDwellTime(testing, now)).toBe(now - Date.parse("2026-11-12T12:00:00Z"));
    const done = makeRequirement({
      process: "完成",
      cloudFields: { completedDate: "2026-11-01T00:00:00Z" },
    });
    expect(proposalDwellTime(done, now)).toBe(now - Date.parse("2026-11-01T00:00:00Z"));
  });

  it("is undefined for missing stage start, future start, and unknown process", () => {
    expect(proposalDwellTime(makeRequirement({ process: "分析" }), now)).toBeUndefined();
    expect(
      proposalDwellTime(
        makeRequirement({ process: "初始", createdAt: "2027-01-01T00:00:00Z" }),
        now,
      ),
    ).toBeUndefined();
    expect(
      proposalDwellTime(
        makeRequirement({
          process: "未知阶段",
          cloudFields: { turnAnalysisTime: "2026-11-11T00:00:00Z" },
        }),
        now,
      ),
    ).toBeUndefined();
    expect(proposalDwellTime(makeRequirement({ process: undefined }), now)).toBeUndefined();
    // exactly now -> 0 elapsed is valid
    expect(
      proposalDwellTime(
        makeRequirement({ process: "初始", createdAt: new Date(now).toISOString() }),
        now,
      ),
    ).toBe(0);
  });

  it("formats minute/hour/day boundaries in both locales", () => {
    const min = 60_000;
    expect(formatProposalDwellTime(0, true)).toBe("少于 1 分钟");
    expect(formatProposalDwellTime(0, false)).toBe("<1 min");
    expect(formatProposalDwellTime(min - 1, true)).toBe("少于 1 分钟");
    expect(formatProposalDwellTime(min, true)).toBe("1 分钟");
    expect(formatProposalDwellTime(59 * min, false)).toBe("59 min");
    expect(formatProposalDwellTime(60 * min - 1, true)).toBe("59 分钟");
    expect(formatProposalDwellTime(60 * min, true)).toBe("1 小时");
    expect(formatProposalDwellTime(23 * 60 * min, false)).toBe("23 h");
    expect(formatProposalDwellTime(24 * 60 * min - min, true)).toBe("23 小时");
    expect(formatProposalDwellTime(24 * 60 * min, true)).toBe("1 天");
    expect(formatProposalDwellTime(49 * 60 * min, false)).toBe("2 d");
  });
});

describe("proposalColumnValue cloud-field coercion", () => {
  it("maps built-in columns", () => {
    const item = makeRequirement({
      title: "T",
      srIds: ["a", "b"],
      submittedBy: "",
      owner: "s00000002",
      delivererOwner: "s00000003",
      seId: "s00000004",
      de: "s00000005",
      te: "s00000006",
    });
    expect(proposalColumnValue(item, "title", titles, now)).toBe("T");
    expect(proposalColumnValue(item, "srCount", titles, now)).toBe(2);
    expect(proposalColumnValue(item, "submitter", titles, now)).toBeUndefined();
    expect(proposalColumnValue(item, "owner", titles, now)).toBe("s00000003");
    expect(proposalColumnValue(item, "requester", titles, now)).toBe("s00000002");
    expect(proposalColumnValue(item, "designOwner", titles, now)).toBe("s00000004");
    expect(proposalColumnValue(item, "developmentOwner", titles, now)).toBe("s00000005");
    expect(proposalColumnValue(item, "testingOwner", titles, now)).toBe("s00000006");
    expect(proposalPerson(item, "owner")).toBe("s00000003");
    expect(proposalColumnValue(item, "date", titles, now)).toBe(Date.parse(item.createdAt));
    expect(proposalColumnValue(item, "version", titles, now)).toBeUndefined();
    expect(
      proposalColumnValue(
        makeRequirement({ documentVersion: { number: 7 } }),
        "version",
        titles,
        now,
      ),
    ).toBe(7);
  });

  it("coerces date, number, boolean and array cloud fields; falls back for workload sum", () => {
    const item = makeRequirement({
      cloudFields: {
        developEndTime: "2026-12-01 09:00:00",
        pmsWorkloadKloc: "12.5",
        priorityLevel: "高",
        needDevelop: true,
        isDecompose: false,
        labels: ["甲", "乙"],
        estimatedWorkloadManday: "3",
        serviceName: "svc",
      },
    });
    expect(proposalColumnValue(item, "developEndTime", titles, now)).toBe(
      Date.parse("2026-12-01T09:00:00+08:00"),
    );
    expect(proposalColumnValue(item, "pmsWorkloadKloc", titles, now)).toBe(12.5);
    expect(proposalColumnValue(item, "needDevelop", titles, now)).toBe(1);
    expect(proposalColumnValue(item, "isDecompose", titles, now)).toBe(0);
    expect(proposalColumnValue(item, "labels", titles, now)).toBe("甲、乙");
    expect(proposalColumnValue(item, "priorityLevel", titles, now)).toBe("高");
    expect(proposalColumnValue(item, "estimatedWorkloadManday", titles, now)).toBe(3);

    const summed = makeRequirement({ cloudFields: { sumWorkloadManday: 8 } });
    expect(proposalColumnValue(summed, "estimatedWorkloadManday", titles, now)).toBe(8);
    // direct field wins over the sum fallback
    const both = makeRequirement({
      cloudFields: { estimatedWorkloadManday: 2, sumWorkloadManday: 8 },
    });
    expect(proposalColumnValue(both, "estimatedWorkloadManday", titles, now)).toBe(2);
    // non-numeric text in a number column stays text
    expect(
      proposalColumnValue(
        makeRequirement({ cloudFields: { pmsWorkloadKloc: "unknown" } }),
        "pmsWorkloadKloc",
        titles,
        now,
      ),
    ).toBe("unknown");
    expect(proposalColumnValue(makeRequirement(), "labels", titles, now)).toBeUndefined();
  });
});

describe("compareProposalValues", () => {
  const collator = new Intl.Collator("en", { numeric: true });
  it("always sorts undefined last regardless of direction", () => {
    for (const dir of ["ascending", "descending"] as const) {
      expect(compareProposalValues(undefined, 1, dir, collator)).toBe(1);
      expect(compareProposalValues(1, undefined, dir, collator)).toBe(-1);
      expect(compareProposalValues(undefined, undefined, dir, collator)).toBe(0);
      expect(compareProposalValues(undefined, "x", dir, collator)).toBe(1);
    }
  });

  it("compares numbers numerically and strings with the collator", () => {
    expect(compareProposalValues(2, 10, "ascending", collator)).toBeLessThan(0);
    expect(compareProposalValues(2, 10, "descending", collator)).toBeGreaterThan(0);
    expect(compareProposalValues("a2", "a10", "ascending", collator)).toBeLessThan(0);
    expect(compareProposalValues("same", "same", "ascending", collator)).toBe(0);
    // mixed types go through collator on String()
    expect(compareProposalValues(5, "10", "ascending", collator)).toBeLessThan(0);
  });
});

describe("filter helpers beyond the flat suite", () => {
  it("classifies filterable columns by group plus extras", () => {
    expect(isFilterableProposalColumn("owner")).toBe(true); // people
    expect(isFilterableProposalColumn("process")).toBe(true); // option
    expect(isFilterableProposalColumn("priorityLevel")).toBe(true); // option
    expect(isFilterableProposalColumn("release")).toBe(true); // extra
    expect(isFilterableProposalColumn("version")).toBe(true); // extra
    expect(isFilterableProposalColumn("domain")).toBe(true); // extra
    expect(isFilterableProposalColumn("title")).toBe(false); // basic
    expect(isFilterableProposalColumn("id")).toBe(false);
    expect(isFilterableProposalColumn("date")).toBe(false); // date group
    expect(isFilterableProposalColumn("srCount")).toBe(false); // number
    expect(isFilterableProposalColumn("serviceName")).toBe(true); // extra text
    expect(isFilterableProposalColumn("labels")).toBe(true);
  });

  it("filter values for process/submitter/cloud scalars and booleans", () => {
    const item = makeRequirement({
      process: undefined,
      submittedBy: "",
      cloudFields: { needBreak: true, priorityLevel: "中", labels: [] },
    });
    expect(proposalFilterValues(item, "process")).toEqual([""]);
    expect(proposalFilterValues(item, "submitter")).toEqual([""]);
    expect(proposalFilterValues(item, "needBreak")).toEqual(["true"]);
    expect(proposalFilterValues(item, "priorityLevel")).toEqual(["中"]);
    expect(proposalFilterValues(item, "labels")).toEqual([""]);
    expect(proposalFilterValues(item, "serviceName")).toEqual([""]);
  });

  it("filter labels: english process, unknown process, bool options, people display", () => {
    expect(proposalFilterLabel("process", "开发", titles, false)).toBe("Development");
    expect(proposalFilterLabel("process", "已上线", titles, false)).toBe("已上线");
    expect(proposalFilterLabel("process", "已上线", titles, true)).toBe("已上线");
    expect(proposalFilterLabel("needBreak", "true", titles, false)).toBe("Yes");
    expect(proposalFilterLabel("needBreak", "true", titles, true)).toBe("是");
    expect(proposalFilterLabel("needBreak", "false", titles, false)).toBe("No");
    expect(proposalFilterLabel("owner", "s12345678", titles, false)).toBe("12345678");
    expect(proposalFilterLabel("owner", "张三", titles, true)).toBe("张三");
    expect(proposalFilterLabel("priorityLevel", "", titles, false)).toBe("Not set");
    expect(proposalFilterLabel("version", "confirmed", titles, false)).toBe("Confirmed");
    expect(proposalFilterLabel("version", "anything", titles, true)).toBe("草稿");
    expect(proposalProcessLabel("测试", false)).toBe("Testing");
    expect(proposalProcessLabel("测试", true)).toBe("测试");
  });
});

describe("readLegacyProposalPreferences hardening", () => {
  const key = "aireq.proposal-columns:test-extended";
  function stub(raw: string | null) {
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => (k === key ? raw : null) },
    });
  }
  afterEach(() => vi.unstubAllGlobals());

  it("returns undefined for missing, corrupt, or column-less storage", () => {
    stub(null);
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
    stub("{not json");
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
    stub(JSON.stringify({ columns: [] }));
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
    stub(JSON.stringify({ columns: ["bogus", 42, null] }));
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
    stub(JSON.stringify(42));
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
    stub(JSON.stringify({}));
    expect(readLegacyProposalPreferences(key)).toBeUndefined();
  });

  it("dedupes columns, drops unknown ones, and falls back to default sort", () => {
    stub(
      JSON.stringify({
        columns: ["title", "title", "bogus", "id", "id", "owner"],
        sort: { column: "bogus", direction: "ascending" },
      }),
    );
    expect(readLegacyProposalPreferences(key)).toEqual({
      columns: ["title", "id", "owner"],
      sort: { column: "date", direction: "descending" },
    });
  });

  it("rejects a sort column that is not among kept columns except the date-desc default view", () => {
    stub(
      JSON.stringify({
        columns: ["title"],
        sort: { column: "owner", direction: "ascending" },
      }),
    );
    expect(readLegacyProposalPreferences(key)?.sort).toEqual({
      column: "date",
      direction: "descending",
    });
    // date descending is allowed even when date column itself is absent
    stub(
      JSON.stringify({
        columns: ["title"],
        sort: { column: "date", direction: "descending" },
      }),
    );
    expect(readLegacyProposalPreferences(key)?.sort).toEqual({
      column: "date",
      direction: "descending",
    });
    // date ascending without the column is not the special case
    stub(
      JSON.stringify({
        columns: ["title"],
        sort: { column: "date", direction: "ascending" },
      }),
    );
    expect(readLegacyProposalPreferences(key)?.sort).toEqual({
      column: "date",
      direction: "descending",
    });
  });

  it("preserves only boolean autoFit and an in-columns sort", () => {
    stub(
      JSON.stringify({
        autoFit: "yes",
        columns: ["id"],
        sort: { column: "id", direction: "ascending" },
      }),
    );
    const prefs = readLegacyProposalPreferences(key);
    expect(prefs).toEqual({
      columns: ["id"],
      sort: { column: "id", direction: "ascending" },
    });
    expect(prefs && "autoFit" in prefs).toBe(false);
    stub(
      JSON.stringify({
        autoFit: false,
        columns: ["id"],
        sort: { column: "id", direction: "sideways" },
      }),
    );
    expect(readLegacyProposalPreferences(key)).toEqual({
      autoFit: false,
      columns: ["id"],
      sort: { column: "date", direction: "descending" },
    });
  });

  it("a column named like prototype keys cannot smuggle sort validation", () => {
    stub(
      JSON.stringify({
        columns: ["constructor", "title"],
        sort: { column: "constructor", direction: "ascending" },
      }),
    );
    expect(readLegacyProposalPreferences(key)).toEqual({
      columns: ["title"],
      sort: { column: "date", direction: "descending" },
    });
  });
});
