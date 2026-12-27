// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import type { ToolCallListModelsDisplay } from "@zcode/shared/zcode-protocol-v4";
import {
  buttonByLabel,
  click,
  expand,
  makeNode,
  makePlatform,
  renderToolNode,
  textOf,
} from "./fixtures.js";

describe("model catalog card", () => {
  it("groups model rows by visible provider names, marks the current model, and puts canonical IDs in tooltips", async () => {
    const display: ToolCallListModelsDisplay = {
      kind: "list_models",
      current: "org-771/nova",
      truncated: true,
      models: [
        {
          id: "org-771/nova",
          providerId: "org-771",
          providerLabel: "团队模型",
          modelId: "nova",
          reasoningLevels: ["low", "ultra"],
          defaultReasoningLevel: "low",
          contextWindow: 128_000,
        },
        {
          id: "org-991/forge",
          providerId: "org-991",
          modelId: "forge",
          reasoningLevels: [],
          disabledReason: "缺少访问凭据",
          contextWindow: 1_500_000,
        },
        {
          id: "org-771/linen",
          providerId: "org-771",
          modelId: "linen",
          reasoningLevels: ["medium"],
          contextWindow: 800,
        },
      ],
    };
    const { container } = renderToolNode(
      makeNode({
        toolName: "ListModels",
        raw: { display },
        output: "<models>raw provider identifiers</models>",
      }),
    );
    expect(textOf(container)).toContain("3 个模型");
    expect(textOf(container)).not.toContain("nova");
    await expand(container);

    const rows = [...container.querySelectorAll<HTMLElement>("[data-model-id]")];
    expect(rows.map((row) => row.dataset.modelId)).toEqual([
      "org-771/nova",
      "org-771/linen",
      "org-991/forge",
    ]);
    expect(rows[0]?.textContent).toMatch(/nova.*当前.*128K/);
    expect(rows[0]?.title).toBe("思考强度：低 · 极致（默认 低）\norg-771/nova");
    expect(rows[1]?.textContent).toContain("800");
    expect(rows[2]?.textContent).toMatch(/forge.*缺少访问凭据.*1\.5M/);
    expect(rows[2]?.title).toBe("没有思考强度档位\norg-991/forge");
    expect(container.querySelectorAll("[data-model-current]")).toHaveLength(1);
    expect(textOf(container)).toContain("团队模型");
    expect(textOf(container)).toContain("模型供应商");
    expect(textOf(container)).toContain("未显示全部模型");
    expect(textOf(container)).not.toMatch(/org-771|org-991|raw provider identifiers/);
  });

  it("reads a legacy JSON catalog containing valid rows and skips incomplete entries", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "ListModels",
        raw: {
          rawOutput: JSON.stringify({
            models: [
              null,
              { id: "old/broken" },
              {
                id: "old/valid",
                providerId: "old",
                providerLabel: "旧目录",
                modelId: "valid",
                contextWindow: 1_000_000,
              },
            ],
          }),
        },
      }),
    );
    expect(textOf(container)).toContain("1 个模型");
    await expand(container);
    expect(textOf(container)).toMatch(/旧目录.*valid.*1M/);
    expect(textOf(container)).not.toContain("broken");
  });

  it("distinguishes an empty catalog from a failed read and an unstructured historical response", async () => {
    const node = makeNode({ toolName: "ListModels", output: { models: [] } });
    const { container, update } = renderToolNode(node);
    expect(textOf(container)).toContain("这台机器上没有配置模型");
    expect(container.querySelector("[aria-label='展开工具详情']")).toBeNull();

    update({
      ...node,
      toolCall: {
        ...node.toolCall,
        status: "failed",
        output: undefined,
        error: "模型注册表不可用",
      },
    });
    expect(textOf(container)).not.toContain("这台机器上没有配置模型");
    expect(textOf(container)).toContain("执行失败");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain("模型注册表不可用");

    update({ ...node, toolCall: { ...node.toolCall, output: "legacy catalog response" } });
    await expand(container);
    expect(textOf(container)).toContain("legacy catalog response");
  });
});

describe("knowledge and native fallback cards", () => {
  const excerpt = {
    library: "团队手册",
    path: "runbooks/release.md",
    lineStart: 8,
    lineEnd: 11,
    text: "灰度完成后再切换流量",
    truncated: true,
  };

  it("knowledge search shows match count and pagination, then renders a structured excerpt instead of raw text", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__docs_knowledge_search",
        input: { query: "发布流程" },
        output: "raw match representation",
        raw: {
          display: { kind: "knowledge_search", status: "ok", matches: [excerpt], hasNext: true },
        },
      }),
    );
    expect(textOf(container)).toContain("知识库搜索");
    expect(textOf(container)).toContain("本页 1 条命中 · 还有下一页");
    await expand(container);
    expect(textOf(container)).toContain("团队手册 · runbooks/release.md · 第 8–11 行");
    expect(textOf(container)).toContain("灰度完成后再切换流量");
    expect(textOf(container)).toContain("摘录已截断");
    expect(textOf(container)).not.toContain("raw match representation");
  });

  it.each([
    ["no_published_index", "暂无已发布的知识库索引"],
    ["ok", "未找到匹配"],
  ])("knowledge search status %s has its own reason for zero hits", async (status, message) => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__knowledge_search",
        input: { query: "下一版" },
        raw: { display: { kind: "knowledge_search", status, matches: [], hasNext: false } },
      }),
    );
    expect(textOf(container)).toContain(message);
    await expand(container);
    expect(container.querySelector("[data-fallback-details]")?.textContent).toContain(message);
  });

  it("replaces previously displayed knowledge hits with a copyable failure reason", async () => {
    const reason = "知识库连接超时，请稍后重试";
    const platform = makePlatform();
    const node = makeNode({
      toolName: "mcp__docs_knowledge_search",
      input: { query: "发布流程" },
      raw: {
        display: { kind: "knowledge_search", status: "ok", matches: [excerpt], hasNext: true },
      },
    });
    const { container, update } = renderToolNode(node, { platform: platform.service });
    await expand(container);
    expect(textOf(container)).toContain(excerpt.text);

    update({ ...node, toolCall: { ...node.toolCall, status: "failed", error: reason } });
    expect(textOf(container)).not.toContain(excerpt.text);
    expect(textOf(container)).not.toContain("未找到匹配");
    await click(buttonByLabel(container, "查看失败原因"));
    expect(textOf(container)).toContain(reason);
    await click(buttonByLabel(container, "复制"));
    expect(platform.clipboard).toEqual([reason]);
  });

  it("knowledge fetch shows actual line span and both continuation directions", async () => {
    const { container } = renderToolNode(
      makeNode({
        toolName: "mcp__docs_knowledge_fetch",
        input: { path: excerpt.path },
        raw: {
          display: {
            kind: "knowledge_fetch",
            excerpt: { ...excerpt, truncated: false },
            hasNext: true,
            hasPrevious: true,
          },
        },
      }),
    );
    expect(textOf(container)).toContain("已读取第 8–11 行");
    await expand(container);
    expect(textOf(container)).toContain(excerpt.text);
    expect(textOf(container)).toContain("还有上一页");
    expect(textOf(container)).toContain("还有下一页");
    expect(textOf(container)).not.toContain("摘录已截断");
  });

  it("vibe_send shows the confirmed worker and exact dispatched message instead of low-level response", async () => {
    const platform = makePlatform();
    const { container } = renderToolNode(
      makeNode({
        toolName: "vibe_send",
        input: { session: "reviewer-2", message: "检查预算边界" },
        output: "internal dispatch receipt",
        raw: {
          display: {
            kind: "vibe",
            result: { op: "send", id: "reviewer-2", mode: "queued", message: "检查预算边界" },
          },
        },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("向子代理发消息");
    await expand(container);
    expect(textOf(container)).toContain("子代理：reviewer-2");
    expect(textOf(container)).not.toContain("internal dispatch receipt");
    await click(buttonByLabel(container, "复制 发送内容"));
    expect(platform.clipboard).toEqual(["检查预算边界"]);
  });

  it.each([
    ["vibe_spawn", { op: "spawn", id: "reviewer-2" }, "子代理：reviewer-2"],
    [
      "vibe_wait",
      {
        op: "wait",
        settled: [{ id: "reviewer-2", status: "failed" }],
        stillRunning: ["writer-1"],
        timedOut: true,
      },
      "等待超时reviewer-2 · 失败writer-1 · 执行中",
    ],
    [
      "vibe_list",
      { op: "list", workers: [{ id: "writer-1", state: "running", queued: 2 }] },
      "writer-1 · 执行中 · 排队 2 条",
    ],
    ["vibe_kill", { op: "kill", id: "writer-1", cancelledTurn: true }, "已取消进行中的轮次"],
  ] as const)("%s displays a readable result", async (toolName, result, expected) => {
    const { container } = renderToolNode(
      makeNode({ toolName, raw: { display: { kind: "vibe", result } } }),
    );
    await expand(container);
    expect(textOf(container)).toContain(expected);
  });

  it("Eval exposes executed code and copies other parameters without duplicating the program", async () => {
    const platform = makePlatform();
    const code = "return { total: 4 + 6 }";
    const { container } = renderToolNode(
      makeNode({
        toolName: "Eval",
        input: { title: "计算合计", code, timeout: 1500 },
        output: { total: 10 },
        raw: { outputTruncated: true },
      }),
      { platform: platform.service },
    );
    expect(textOf(container)).toContain("计算合计");
    await expand(container);
    expect(textOf(container)).toContain('"total": 10');
    expect(textOf(container)).toContain("结果已截断");
    await click(buttonByLabel(container, "复制 代码"));
    await click(buttonByLabel(container, "复制 调用参数"));
    expect(platform.clipboard).toEqual([
      code,
      JSON.stringify({ title: "计算合计", timeout: 1500 }, null, 2),
    ]);
  });
});
