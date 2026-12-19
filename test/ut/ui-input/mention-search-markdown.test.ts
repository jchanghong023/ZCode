import { describe, expect, it } from "vitest";
import {
  buildFileMentionMarkdown,
  buildSessionMentionMarkdown,
  buildSkillMentionMarkdown,
  ELEMENT_MENTION_SCHEME,
  formatSkillMentionDisplayLabel,
  parseMentionMarkdown,
} from "../../../packages/ui/src/mentions/mentionMarkdown.js";
import {
  buildVisibleMentionGroups,
  filterMentionItemsWithOptions,
  getMentionGroupLimitForQuery,
  hasMentionQuery,
  type MentionResultGroup,
} from "../../../packages/ui/src/mentions/mentionSearch.js";
import type { MentionItem } from "../../../packages/ui/src/mentions/mentionTypes.js";
import {
  EMPTY_SCROLL_MASK_STATE,
  getVerticalScrollMaskStyle,
  resolveVerticalScrollMaskState,
} from "../../../packages/ui/src/mentions/components/scrollMask.js";

function mention(partial: Partial<MentionItem>): MentionItem {
  return {
    id: partial.id ?? partial.label ?? "id",
    category: "files",
    label: "",
    description: "",
    value: "",
    markdown: "",
    ...partial,
  };
}

describe("mention query helpers", () => {
  it("hasMentionQuery trims", () => {
    expect(hasMentionQuery(" x ")).toBe(true);
    expect(hasMentionQuery("   ")).toBe(false);
    expect(hasMentionQuery("")).toBe(false);
  });

  it("group limit is the preview default only for an empty query", () => {
    expect(getMentionGroupLimitForQuery("  ", 7)).toBe(7);
    expect(getMentionGroupLimitForQuery("abc")).toBeUndefined();
  });

  it("visible groups drop empty settled groups but keep loading/error/notice ones", () => {
    const group = (partial: Partial<MentionResultGroup>): MentionResultGroup => ({
      id: "g",
      title: "G",
      items: [],
      loading: false,
      errorText: null,
      emptyText: "",
      ...partial,
    });
    const visible = buildVisibleMentionGroups([
      group({ id: "empty" }),
      group({ id: "loading", loading: true }),
      group({ id: "error", errorText: "boom" }),
      group({ id: "notice", noticeText: "hint" }),
      group({ id: "items", items: [mention({ label: "x" })] }),
    ]);
    expect(visible.map((g) => g.id)).toEqual(["loading", "error", "notice", "items"]);
  });
});

describe("filterMentionItemsWithOptions with empty query", () => {
  const file = mention({ id: "f", label: "a.ts", data: { kind: "file" } });
  const dir = mention({ id: "d", label: "src", data: { kind: "directory" } });
  const skill = mention({ id: "s", category: "skills", label: "rev", data: { kind: "directory" } });

  it("requireQuery returns nothing instead of flooding the panel", () => {
    expect(filterMentionItemsWithOptions([file, dir], "  ", { requireQuery: true })).toEqual([]);
  });

  it("without requireQuery, directories sink below files but non-files keep place", () => {
    const sorted = filterMentionItemsWithOptions([dir, skill, file], "");
    expect(sorted.map((m) => m.id)).toEqual(["s", "f", "d"]);
  });

  it("applies limits: truncates fractions, zero empties, Infinity keeps all", () => {
    const many = [file, dir, skill];
    expect(filterMentionItemsWithOptions(many, "", { limit: 2.9 })).toHaveLength(2);
    expect(filterMentionItemsWithOptions(many, "", { limit: 0 })).toEqual([]);
    expect(filterMentionItemsWithOptions(many, "", { limit: -3 })).toEqual([]);
    expect(
      filterMentionItemsWithOptions(many, "", { limit: Number.POSITIVE_INFINITY }),
    ).toHaveLength(3);
  });
});

describe("filterMentionItemsWithOptions scoring", () => {
  it("ranks label prefix over substring over english subsequence, keyword still found", () => {
    const prefix = mention({
      id: "p",
      label: "github.ts",
      value: "github.ts",
      description: "repo",
    });
    const substring = mention({
      id: "s",
      label: "mygithub.ts",
      value: "mygithub.ts",
      description: "repo",
    });
    const subsequence = mention({
      id: "q",
      label: "guitar.ts",
      value: "guitar.ts",
      description: "repo",
    });
    const keyword = mention({
      id: "k",
      label: "unrelated.ts",
      value: "z",
      description: "repo",
      keywords: ["git-helper"],
    });
    const result = filterMentionItemsWithOptions([keyword, subsequence, substring, prefix], "git");
    expect(result.map((m) => m.id)).toEqual(["p", "s", "q", "k"]);
  });

  it("Han queries match prefix/substring only, never loose subsequences", () => {
    const exact = mention({ id: "e", label: "浏器设置", value: "a", description: "d" });
    const loose = mention({ id: "l", label: "浏览器操作", value: "b", description: "d" });
    expect(filterMentionItemsWithOptions([loose, exact], "浏器").map((m) => m.id)).toEqual(["e"]);
    // 连续子串仍然命中。
    expect(filterMentionItemsWithOptions([loose], "览器").map((m) => m.id)).toEqual(["l"]);
  });

  it("non-matching items are excluded and query case is ignored", () => {
    const a = mention({ id: "a", label: "ReadMe.md", value: "ReadMe.md", description: "docs" });
    expect(filterMentionItemsWithOptions([a], "readme").map((m) => m.id)).toEqual(["a"]);
    expect(filterMentionItemsWithOptions([a], "qqqq")).toEqual([]);
  });
});

describe("mention markdown builders", () => {
  it("file mentions use basename label and a ./ relative destination", () => {
    expect(buildFileMentionMarkdown("src/components/Button.tsx", "Button.tsx")).toBe(
      "[Button.tsx](./src/components/Button.tsx)",
    );
    expect(buildFileMentionMarkdown("/abs/path.ts", "path.ts")).toBe("[path.ts](/abs/path.ts)");
    expect(buildFileMentionMarkdown("../up.ts", "up.ts")).toBe("[up.ts](../up.ts)");
  });

  it("directory mentions end with a single trailing slash", () => {
    expect(buildFileMentionMarkdown("src/docs/", "docs", "directory")).toBe("[docs](./src/docs/)");
    expect(buildFileMentionMarkdown("src/docs//", "docs", "directory")).toBe("[docs](./src/docs/)");
  });

  it("destinations with spaces use angle brackets; parens/brackets are escaped", () => {
    expect(buildFileMentionMarkdown("my docs/a b.ts", "a b.ts")).toBe(
      "[a b.ts](<./my docs/a b.ts>)",
    );
    expect(buildFileMentionMarkdown("x(y).ts", "x(y).ts")).toBe("[x(y).ts](./x\\(y\\).ts)");
    expect(buildFileMentionMarkdown("x.ts", "a[b].ts")).toBe("[a\\[b\\].ts](./x.ts)");
  });

  it("skill mentions carry $ label and optional path; session mentions handle id-as-label", () => {
    expect(buildSkillMentionMarkdown("code-review")).toBe("$code-review");
    expect(buildSkillMentionMarkdown("code-review", "skills/review/SKILL.md")).toBe(
      "[$code-review](./skills/review/SKILL.md)",
    );
    expect(buildSessionMentionMarkdown("sess_1", "My Chat")).toBe("[#My Chat](#sess_1)");
    expect(buildSessionMentionMarkdown("sess_1", "sess_1")).toBe("#sess_1");
    expect(buildSessionMentionMarkdown("sess_1")).toBe("#sess_1");
    expect(buildSessionMentionMarkdown("sess_1", "  ")).toBe("#sess_1");
  });
});

describe("parseMentionMarkdown", () => {
  it("round-trips file, directory, skill and session builders", () => {
    expect(parseMentionMarkdown(buildFileMentionMarkdown("src/a.ts", "a.ts"))).toEqual([
      { type: "file", label: "a.ts", href: "./src/a.ts" },
    ]);
    expect(parseMentionMarkdown(buildFileMentionMarkdown("src/docs", "docs", "directory"))).toEqual(
      [{ type: "directory", label: "docs" }],
    );
    expect(parseMentionMarkdown(buildSkillMentionMarkdown("code-review", "s/SKILL.md"))).toEqual([
      { type: "skill", label: "code-review" },
    ]);
    expect(parseMentionMarkdown(buildSessionMentionMarkdown("sess_9", "Title"))).toEqual([
      { type: "session", label: "Title" },
    ]);
  });

  it("unescapes labels and keeps windows backslashes in hrefs", () => {
    const parts = parseMentionMarkdown("[a\\[b\\].ts](./x\\(y\\).ts)");
    expect(parts).toEqual([{ type: "file", label: "a[b].ts", href: "./x(y).ts" }]);
    const win = parseMentionMarkdown("[a.ts](.\\dir\\a.ts)");
    expect(win).toEqual([{ type: "file", label: "a.ts", href: ".\\dir\\a.ts" }]);
  });

  it("angle-bracket destinations with spaces parse back to the raw path", () => {
    expect(parseMentionMarkdown("[a b.ts](<./my docs/a b.ts>)")).toEqual([
      { type: "file", label: "a b.ts", href: "./my docs/a b.ts" },
    ]);
  });

  it("classifies element and plugin destinations, stripping @/# label prefixes", () => {
    expect(parseMentionMarkdown(`[@Button](${ELEMENT_MENTION_SCHEME}el-1)`)).toEqual([
      { type: "element", label: "Button" },
    ]);
    const plugin = "[@x](plugin://thing)";
    expect(parseMentionMarkdown(plugin)).toEqual([{ type: "text", text: plugin }]);
  });

  it("inline tokens split text from skill/command/subagent/session mentions", () => {
    const parts = parseMentionMarkdown("run /model then @agent $skill #sess_1 done");
    expect(parts).toEqual([
      { type: "text", text: "run " },
      { type: "command", label: "model" },
      { type: "text", text: " then " },
      { type: "subagent", label: "agent" },
      { type: "text", text: " " },
      { type: "skill", label: "skill" },
      { type: "text", text: " " },
      { type: "session", label: "sess_1" },
      { type: "text", text: " done" },
    ]);
  });

  it("accepts tui-64 session ids inline and in links, rejects short ones", () => {
    const id = `tui-${"a".repeat(64)}`;
    expect(parseMentionMarkdown(`see #${id} end`)).toEqual([
      { type: "text", text: "see " },
      { type: "session", label: id },
      { type: "text", text: " end" },
    ]);
    expect(parseMentionMarkdown(`[Chat](#${id})`)).toEqual([{ type: "session", label: "Chat" }]);
    expect(parseMentionMarkdown("see #tui-abc end")).toEqual([
      { type: "text", text: "see #tui-abc end" },
    ]);
  });

  it("mid-word tokens and trailing punctuation are not mentions", () => {
    expect(parseMentionMarkdown("mail a@b.com end")).toEqual([
      { type: "text", text: "mail a@b.com end" },
    ]);
    expect(parseMentionMarkdown("plain text only")).toEqual([
      { type: "text", text: "plain text only" },
    ]);
    expect(parseMentionMarkdown("")).toEqual([]);
  });

  it("mixes links and inline tokens in one message", () => {
    const parts = parseMentionMarkdown(
      `check ${buildFileMentionMarkdown("src/a.ts", "a.ts")} and $rev`,
    );
    expect(parts).toEqual([
      { type: "text", text: "check " },
      { type: "file", label: "a.ts", href: "./src/a.ts" },
      { type: "text", text: " and " },
      { type: "skill", label: "rev" },
    ]);
  });
});

describe("vertical scroll mask", () => {
  it("no overflow (within 1px tolerance) never masks", () => {
    expect(
      resolveVerticalScrollMaskState({ clientHeight: 100, scrollHeight: 100, scrollTop: 0 }),
    ).toBe(EMPTY_SCROLL_MASK_STATE);
    expect(
      resolveVerticalScrollMaskState({ clientHeight: 100, scrollHeight: 101, scrollTop: 1 }),
    ).toBe(EMPTY_SCROLL_MASK_STATE);
  });

  it("edges fade only on the side that still has content beyond", () => {
    const metrics = { clientHeight: 100, scrollHeight: 300 };
    expect(resolveVerticalScrollMaskState({ ...metrics, scrollTop: 0 })).toEqual({
      showTop: false,
      showBottom: true,
    });
    expect(resolveVerticalScrollMaskState({ ...metrics, scrollTop: 200 })).toEqual({
      showTop: true,
      showBottom: false,
    });
    expect(resolveVerticalScrollMaskState({ ...metrics, scrollTop: 100 })).toEqual({
      showTop: true,
      showBottom: true,
    });
    // 1px 内带视为到边。
    expect(resolveVerticalScrollMaskState({ ...metrics, scrollTop: 1 }).showTop).toBe(false);
    expect(resolveVerticalScrollMaskState({ ...metrics, scrollTop: 199 }).showBottom).toBe(false);
  });

  it("style is undefined when nothing fades, gradient otherwise", () => {
    expect(getVerticalScrollMaskStyle({ showTop: false, showBottom: false })).toBeUndefined();
    const both = getVerticalScrollMaskStyle({ showTop: true, showBottom: true })!;
    expect(both.maskImage).toContain("linear-gradient(to bottom");
    expect(both.maskImage).toContain("transparent 0px");
    expect(both.maskImage).toContain("transparent 100%");
    expect(both.maskRepeat).toBe("no-repeat");
    const topOnly = getVerticalScrollMaskStyle({ showTop: true, showBottom: false })!;
    expect(topOnly.maskImage).toContain("black 100%");
    expect(topOnly.maskImage).not.toContain("transparent 100%");
  });
});

describe("formatSkillMentionDisplayLabel", () => {
  it.each([
    ["code-review", "Code Review"],
    ["my_skill_name", "My Skill Name"],
    ["UPPER", "Upper"],
    ["Code-Review Pro", "Code-Review Pro"],
    ["  padded name ", "padded name"],
    ["", ""],
    ["---", "---"],
  ])("%j -> %j", (input, expected) => {
    expect(formatSkillMentionDisplayLabel(input)).toBe(expected);
  });
});
