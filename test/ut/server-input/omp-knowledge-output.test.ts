import { describe, expect, it } from "bun:test";
import { ompKnowledgeOutput } from "../../../packages/server/src/production/omp-knowledge-output.js";

function excerpt(over: Record<string, unknown> = {}) {
  return {
    library: "lib-a",
    path: "docs/guide.md",
    line_start: 3,
    line_end: 9,
    text: "正文摘录",
    truncated: false,
    ...over,
  };
}

function searchPayload(over: Record<string, unknown> = {}) {
  return { status: "ok", next_cursor: "cur-1", matches: [excerpt()], ...over };
}

function fetchPayload(over: Record<string, unknown> = {}) {
  return { ...excerpt(), next_ref: "n-1", previous_ref: null, ...over };
}

const SEARCH = "mcp__knowledge_search";
const FETCH = "mcp__knowledge_fetch";

describe("ompKnowledgeOutput 工具名识别", () => {
  it("非 knowledge 工具、裸名、后缀多余的伪名一律不投影", () => {
    for (const name of [
      "bash",
      "knowledge_search",
      "mcp__knowledge_search_extra",
      "mcp__other_search",
      "mcp__knowledge",
      "",
    ]) {
      expect(ompKnowledgeOutput(name, null, searchPayload())).toBeUndefined();
    }
  });

  it("带服务端前缀与大小写变体可识别 search/fetch", () => {
    expect(
      ompKnowledgeOutput("mcp__aireq_knowledge_search", null, searchPayload())?.display,
    ).toMatchObject({ kind: "knowledge_search" });
    expect(ompKnowledgeOutput("MCP__knowledge_fetch", null, fetchPayload())?.display).toMatchObject(
      { kind: "knowledge_fetch" },
    );
    expect(
      ompKnowledgeOutput("mcp__aireq_knowledge_fetch", null, fetchPayload())?.display,
    ).toMatchObject({ kind: "knowledge_fetch" });
  });
});

describe("knowledge_search 投影", () => {
  it("结构化结果投影为展示卡：字段改名、next_cursor 决定 hasNext", () => {
    const out = ompKnowledgeOutput(SEARCH, null, searchPayload());
    expect(out).toEqual({
      text: "",
      display: {
        kind: "knowledge_search",
        status: "ok",
        hasNext: true,
        matches: [
          {
            library: "lib-a",
            path: "docs/guide.md",
            lineStart: 3,
            lineEnd: 9,
            text: "正文摘录",
            truncated: false,
          },
        ],
      },
    });
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ next_cursor: null }))?.display,
    ).toMatchObject({ hasNext: false });
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ next_cursor: undefined }))?.display,
    ).toMatchObject({ hasNext: false });
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ next_cursor: "" }))?.display,
    ).toMatchObject({ hasNext: false });
    // 缺 next_cursor 键也允许（nullish）
    const { next_cursor: _drop, ...rest } = searchPayload();
    expect(ompKnowledgeOutput(SEARCH, null, rest)?.display).toMatchObject({ hasNext: false });
  });

  it("no_published_index 与空 matches 仍是合法卡片", () => {
    expect(
      ompKnowledgeOutput(SEARCH, null, {
        status: "no_published_index",
        next_cursor: null,
        matches: [],
      }),
    ).toEqual({
      text: "",
      display: {
        kind: "knowledge_search",
        status: "no_published_index",
        hasNext: false,
        matches: [],
      },
    });
  });

  it("结构化无效时回退到文本/内容块中的 JSON（字符串、围栏、数组块）", () => {
    const payload = JSON.stringify(searchPayload({ matches: [excerpt({ text: "来自文本" })] }));
    expect(ompKnowledgeOutput(SEARCH, payload, { bogus: true })?.display).toMatchObject({
      matches: [{ text: "来自文本" }],
    });
    expect(
      ompKnowledgeOutput(SEARCH, "```json\n" + payload + "\n```", undefined)?.display,
    ).toMatchObject({
      matches: [{ text: "来自文本" }],
    });
    expect(ompKnowledgeOutput(SEARCH, "```\n" + payload + "\n```", null)?.display).toMatchObject({
      matches: [{ text: "来自文本" }],
    });
    expect(
      ompKnowledgeOutput(
        SEARCH,
        [{ type: "image" }, { type: "text", text: 42 }, { type: "text", text: payload }],
        undefined,
      )?.display,
    ).toMatchObject({ matches: [{ text: "来自文本" }] });
    // 结构化有效时优先于内容文本
    expect(
      ompKnowledgeOutput(
        SEARCH,
        payload,
        searchPayload({ matches: [excerpt({ text: "结构化优先" })] }),
      )?.display,
    ).toMatchObject({
      matches: [{ text: "结构化优先" }],
    });
  });

  it("超过 16 条 matches 的结构化候选被跳过并回退文本，文本里也超限则无卡", () => {
    const many = Array.from({ length: 17 }, () => excerpt());
    const one = JSON.stringify(searchPayload());
    expect(
      ompKnowledgeOutput(SEARCH, one, searchPayload({ matches: many }))?.display,
    ).toMatchObject({
      kind: "knowledge_search",
    });
    expect(
      ompKnowledgeOutput(SEARCH, JSON.stringify(searchPayload({ matches: many })), undefined),
    ).toBeUndefined();
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ matches: "not-array" })),
    ).toBeUndefined();
  });

  it("schema 不合法的摘录（行号非正、缺字段、未知 status）不产卡，坏 JSON 也不产卡", () => {
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ matches: [excerpt({ line_start: 0 })] })),
    ).toBeUndefined();
    expect(
      ompKnowledgeOutput(SEARCH, null, searchPayload({ matches: [excerpt({ line_end: 1.5 })] })),
    ).toBeUndefined();
    const { truncated: _t, ...noTrunc } = excerpt();
    expect(ompKnowledgeOutput(SEARCH, null, searchPayload({ matches: [noTrunc] }))).toBeUndefined();
    expect(ompKnowledgeOutput(SEARCH, null, searchPayload({ status: "weird" }))).toBeUndefined();
    expect(ompKnowledgeOutput(SEARCH, "不是 JSON {", undefined)).toBeUndefined();
    expect(ompKnowledgeOutput(SEARCH, null, null)).toBeUndefined();
    expect(ompKnowledgeOutput(SEARCH, undefined, undefined)).toBeUndefined();
  });

  it("4096 总预算在多条摘录间递减：靠后的摘录被截断并标记 truncated，耗尽后正文为空", () => {
    const big = (ch: string, n: number) => excerpt({ text: ch.repeat(n) });
    const matches = [big("a", 3000), big("b", 3000), big("c", 100)];
    const out = ompKnowledgeOutput(SEARCH, null, searchPayload({ matches }));
    expect(out?.display).toMatchObject({ kind: "knowledge_search" });
    const display = out!.display as unknown as {
      matches: Array<{ text: string; truncated: boolean }>;
    };
    expect(display.matches[0]).toMatchObject({ truncated: false });
    expect(display.matches[0]!.text).toHaveLength(3000);
    // 剩余预算 1096
    expect(display.matches[1]!.text).toHaveLength(1096);
    expect(display.matches[1]!.truncated).toBe(true);
    // 预算已小于 0 被下限到 0（remaining -= min(remaining, len) 后为 0）
    expect(display.matches[2]).toEqual(expect.objectContaining({ text: "", truncated: true }));
  });

  it("已声明 truncated 的短摘录保留标记；超长单条摘录被裁到预算内", () => {
    const out = ompKnowledgeOutput(
      SEARCH,
      null,
      searchPayload({ matches: [excerpt({ truncated: true })] }),
    );
    expect(out?.display).toMatchObject({ matches: [{ truncated: true, text: "正文摘录" }] });
    const long = ompKnowledgeOutput(
      SEARCH,
      null,
      searchPayload({ matches: [excerpt({ text: "x".repeat(5000) })] }),
    );
    const d = long!.display as unknown as { matches: Array<{ text: string; truncated: boolean }> };
    expect(d.matches[0]!.text.length).toBeLessThanOrEqual(4096);
    expect(d.matches[0]!.truncated).toBe(true);
  });

  it("凭据与地址在摘录文本与 library/path 里被脱敏，不原样进入展示卡", () => {
    const out = ompKnowledgeOutput(
      SEARCH,
      null,
      searchPayload({
        matches: [
          excerpt({
            library: "https://internal.example/lib",
            path: "/home/secret/project/file.md",
            text: "api_key=sk-abcdefghijklmnopqrstuvwx 地址 https://example.com/a?token=zzz",
          }),
        ],
      }),
    );
    expect(JSON.stringify(out)).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(JSON.stringify(out)).not.toContain("internal.example");
    expect(JSON.stringify(out)).not.toContain("/home/secret");
    const display = out!.display as unknown as {
      matches: Array<{ text: string; library: string; path: string }>;
    };
    expect(display.matches[0]!.text).toContain("{redacted}");
  });

  it("超长 library/path 被裁剪到展示 schema 上限内而不是整卡拒绝", () => {
    const out = ompKnowledgeOutput(
      SEARCH,
      null,
      searchPayload({ matches: [excerpt({ library: "L".repeat(2000), path: "p".repeat(2000) })] }),
    );
    const display = out!.display as unknown as {
      matches: Array<{ library: string; path: string }>;
    };
    expect(display.matches[0]!.library.length).toBeLessThanOrEqual(512);
    expect(display.matches[0]!.path.length).toBeLessThanOrEqual(512);
  });

  it("内容数组只看前 128 块：128 之后的合法 JSON 不被采用；超 256KiB 文本不解析", () => {
    const payload = JSON.stringify(fetchPayload());
    const filler = { type: "text", text: "{}" };
    const blocks = [...Array.from({ length: 128 }, () => filler), { type: "text", text: payload }];
    expect(ompKnowledgeOutput(FETCH, blocks, undefined)).toBeUndefined();
    const blocksInRange = [
      ...Array.from({ length: 127 }, () => filler),
      { type: "text", text: payload },
    ];
    expect(ompKnowledgeOutput(FETCH, blocksInRange, undefined)?.display).toMatchObject({
      kind: "knowledge_fetch",
    });

    expect(
      ompKnowledgeOutput(SEARCH, " ".repeat(256 * 1024 + 1) + payload, undefined),
    ).toBeUndefined();
  });
});

describe("knowledge_fetch 投影", () => {
  it("结构化 fetch 投影：next/previous_ref 决定 hasNext/hasPrevious（含空串）", () => {
    expect(ompKnowledgeOutput(FETCH, null, fetchPayload())).toEqual({
      text: "",
      display: {
        kind: "knowledge_fetch",
        hasNext: true,
        hasPrevious: false,
        excerpt: {
          library: "lib-a",
          path: "docs/guide.md",
          lineStart: 3,
          lineEnd: 9,
          text: "正文摘录",
          truncated: false,
        },
      },
    });
    expect(
      ompKnowledgeOutput(FETCH, null, fetchPayload({ next_ref: "", previous_ref: "p-1" }))?.display,
    ).toMatchObject({ hasNext: false, hasPrevious: true });
    expect(
      ompKnowledgeOutput(FETCH, null, fetchPayload({ next_ref: null, previous_ref: null }))
        ?.display,
    ).toMatchObject({ hasNext: false, hasPrevious: false });
  });

  it("fetch 缺 next/previous_ref、类型错误时拒绝该候选，可回退文本候选", () => {
    const { next_ref: _n, ...noNext } = fetchPayload();
    expect(ompKnowledgeOutput(FETCH, null, noNext)).toBeUndefined();
    expect(ompKnowledgeOutput(FETCH, null, fetchPayload({ next_ref: 5 }))).toBeUndefined();
    const textPayload = JSON.stringify(fetchPayload({ next_ref: "from-text" }));
    expect(ompKnowledgeOutput(FETCH, textPayload, noNext)?.display).toMatchObject({
      hasNext: true,
    });
    // search 载荷不能冒充 fetch，反之亦然
    expect(ompKnowledgeOutput(FETCH, null, searchPayload())).toBeUndefined();
    expect(ompKnowledgeOutput(SEARCH, null, fetchPayload())).toBeUndefined();
  });

  it("fetch 文本超 4096 被裁剪且标记 truncated，已声明 truncated 不丢失", () => {
    const out = ompKnowledgeOutput(
      FETCH,
      null,
      fetchPayload({ text: "y".repeat(6000), truncated: false }),
    );
    const d = out!.display as unknown as { excerpt: { text: string; truncated: boolean } };
    expect(d.excerpt.text.length).toBeLessThanOrEqual(4096);
    expect(d.excerpt.truncated).toBe(true);
    const marked = ompKnowledgeOutput(FETCH, null, fetchPayload({ truncated: true }));
    expect(marked?.display).toMatchObject({ excerpt: { truncated: true } });
  });

  it("字符串内容、围栏内容与数组文本块三种载体均可产卡", () => {
    const p = JSON.stringify(fetchPayload());
    expect(ompKnowledgeOutput(FETCH, p, undefined)?.display).toMatchObject({
      kind: "knowledge_fetch",
    });
    expect(ompKnowledgeOutput(FETCH, "```json\n" + p + "\n```", undefined)?.display).toMatchObject({
      kind: "knowledge_fetch",
    });
    expect(
      ompKnowledgeOutput(FETCH, [{ type: "text", text: p }], undefined)?.display,
    ).toMatchObject({ kind: "knowledge_fetch" });
  });
});
