// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import type {
  ConversationRow,
  TurnHeaderRow,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { ConversationTurnGroup } from "../../../packages/ui/src/v4/ConversationTurnGroup.js";
import { createConversationTurnRenderUnitsSelector } from "../../../packages/ui/src/v4/conversationTurnRenderUnits.js";
import {
  makePlatform as makePreviewPlatform,
  makeServices,
  providers,
} from "../ui-hooks/harness.js";
import { render } from "../support/render.js";
import {
  click,
  header,
  hook,
  makeContext,
  makePlatform,
  marker,
  renderWith,
  stubMatchMedia,
  stubResizeObserver,
  text,
  tool,
  until,
  user,
  wrap,
} from "../ui-rows/helpers.js";

beforeAll(() => {
  stubMatchMedia();
  stubResizeObserver();
});

function turn(rows: ConversationRow[]) {
  const { tail } = createConversationTurnRenderUnitsSelector()(
    { history: [], tail: rows },
    { nowMs: 6000 },
  );
  if (tail.length !== 1 || !tail[0]) throw new Error("需要恰好一个回合");
  return tail[0];
}

function get(root: ParentNode, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`找不到 ${selector}`);
  return element;
}

it("一次展开原问题两侧的工作过程，但不会展开后续引导段或复制早期答案的副本", async () => {
  const platform = makePlatform();
  const unit = turn([
    header({
      workSegments: [
        { segmentId: "initial", startedAt: 1000, activeMs: 3000 },
        { segmentId: "guide", triggerEntityId: "accepted-guide", startedAt: 4000, activeMs: 2000 },
      ],
    }),
    user({ rowId: 2, text: "先检查依赖" }),
    tool({ rowId: 3, input: { file_path: "/workspace/manifest.json" } }),
    user({ rowId: 4, text: "补充目标版本" }),
    tool({ rowId: 5, input: { file_path: "/workspace/lockfile.json" } }),
    text({ rowId: 6, text: "已检查依赖。" }),
    user({ rowId: 7, entityId: "accepted-guide", guided: true, text: "再检查发布记录" }),
    tool({ rowId: 8, input: { file_path: "/workspace/releases.md" } }),
    text({ rowId: 9, text: "发布记录符合要求。" }),
  ]);
  const { container } = renderWith(
    <ConversationTurnGroup unit={unit} context={makeContext()} />,
    platform.service,
  );
  const [first, second] = container.querySelectorAll<HTMLButtonElement>(
    "button[data-chat-work-status]",
  );
  expect(first?.getAttribute("aria-expanded")).toBe("false");
  expect(second?.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).toContain("补充目标版本");
  expect(
    container.querySelector('[data-row-id="3"], [data-row-id="5"], [data-row-id="8"]'),
  ).toBeNull();

  await click(first!);
  expect(get(container, '[data-row-id="3"]').textContent).toContain("manifest.json");
  expect(get(container, '[data-row-id="5"]').textContent).toContain("lockfile.json");
  expect(
    get(container, '[data-row-id="3"]').compareDocumentPosition(
      get(container, '[data-row-id="4"]'),
    ),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(second?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[data-row-id="8"]')).toBeNull();
  await click(second!);
  expect(get(container, '[data-row-id="8"]').textContent).toContain("releases.md");
  expect(first?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[data-testid="v4-copy-6"]')).toBeNull();
  await click(get(container, '[data-testid="v4-copy-9"]'));
  expect(platform.clipboard).toEqual(["已检查依赖。\n\n发布记录符合要求。"]);
});

it("运行中摘要随正文接续而闭合，后台阻塞只替换进度反馈，不隐藏已完成正文", async () => {
  const answer = text({ rowId: 5, text: "配置已整理，仍在验证。", actions: { canFork: true } });
  const platform = makePlatform();
  const rows = [
    header({ state: "running" }),
    user(),
    tool({
      rowId: 3,
      toolName: "Edit",
      input: { file_path: "/workspace/config.ts", old_string: "alpha", new_string: "beta" },
    }),
    tool({
      rowId: 4,
      toolName: "Edit",
      input: { file_path: "/workspace/config.ts", old_string: "beta", new_string: "gamma" },
    }),
  ];
  const content = (withAnswer: boolean, blocked: boolean) =>
    wrap(
      <ConversationTurnGroup
        unit={turn(withAnswer ? [...rows, answer] : rows)}
        context={makeContext({ chatLoadingBlockedByActiveWork: blocked })}
      />,
      platform.service,
    );
  const { container, rerender } = render(content(false, false));
  const summary = () => get(container, "[data-summary-group-trigger]");
  const loading = "[data-zcode-chat-loading-slot]";
  expect(summary().textContent).toContain("config.ts");
  expect(summary().getAttribute("aria-label")).toMatch(/^修改/);
  expect(container.querySelector(loading)).not.toBeNull();
  await click(summary());
  expect(summary().getAttribute("aria-expanded")).toBe("true");

  rerender(content(true, true));
  expect(container.textContent).toContain(answer.text);
  expect(container.querySelector(loading)).toBeNull();
  expect(summary().getAttribute("aria-expanded")).toBe("true");
  await click(summary());
  expect(summary().textContent).toContain("已修改");
  await click(get(container, '[data-testid="v4-copy-5"]'));
  expect(platform.clipboard).toEqual([answer.text]);
  rerender(content(true, false));
  expect(container.querySelector(loading)).not.toBeNull();
  expect(summary().getAttribute("aria-expanded")).toBe("false");
});

it("浏览器最终截图只显示一次，位于文件摘要与回复操作之间，轮尾分隔线仍在操作之后", async () => {
  const base64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+l6A0AAAAASUVORK5CYII=";
  const navigate = vi.fn();
  const platform = makePlatform();
  const unit = turn([
    header({ fileChanges: { files: 1, additions: 6, deletions: 1 } }),
    user(),
    tool({
      rowId: 3,
      toolName: "mcp__node_repl__js",
      display: {
        kind: "node_repl_images",
        source: "browser_turn_end",
        images: [{ base64, mimeType: "image/png" }],
      },
    }),
    text({ rowId: 4, text: "预览完成。" }),
    marker({
      rowId: 5,
      lane: "turnTailBoundary",
      marker: { type: "forkNotice", parentSessionId: "original", parentRowId: 18 },
    }),
  ]);
  const { container } = renderWith(
    <ConversationTurnGroup unit={unit} context={makeContext({ onNavigateToRow: navigate })} />,
    platform.service,
  );
  const image = get(container, "[data-image-thumbnail-trigger] img");
  expect(image.getAttribute("src")).toBe(`data:image/png;base64,${base64}`);
  expect(container.querySelectorAll("[data-image-thumbnail-trigger] img")).toHaveLength(1);
  const copy = get(container, '[data-testid="v4-copy-4"]');
  const boundary = get(container, 'button[data-marker-type="forkNotice"]');
  const fileSummary = [...container.querySelectorAll("span")].find(
    (el) => el.textContent?.trim() === "+6",
  );
  expect(fileSummary?.compareDocumentPosition(image)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(image.compareDocumentPosition(copy)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(copy.compareDocumentPosition(boundary)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await click(copy);
  await click(boundary);
  expect(platform.clipboard).toEqual(["预览完成。"]);
  expect(navigate).toHaveBeenCalledExactlyOnceWith("original", 18);
});

it("没有助手正文时，已执行 Hook 只在回合结束后留下可操作的详情", async () => {
  const execution = hook({
    rowId: 3,
    executions: [
      {
        hookRunId: "format-check",
        hookIndex: 0,
        didExecute: true,
        state: "completed",
        outcome: "success",
        startedAt: 1200,
        durationMs: 800,
        displayName: "发布格式检查",
        sourceKind: "project",
      },
    ],
  });
  const tree = (state: TurnHeaderRow["state"]) =>
    wrap(
      <ConversationTurnGroup
        context={makeContext({ compactForRemoteControl: true })}
        unit={turn([header({ state }), user(), execution])}
      />,
    );
  const { container, rerender } = render(tree("running"));
  const trigger = '[data-testid="v4-hook-details-trigger-turn-1"]';
  expect(container.querySelector(trigger)).toBeNull();
  rerender(tree("completedSuccess"));
  expect(container.querySelector('[data-v4-message-actions="assistant"]')).toBeNull();
  await click(get(container, trigger));
  const details = '[data-testid="v4-hook-details-content-turn-1"]';
  expect(get(document, details).textContent).toContain("PostToolUse");
  expect(get(document, details).textContent).toContain("800ms");
  await click(get(container, trigger));
  expect(document.querySelector(details)).toBeNull();
});

it("后台失败回合保留后续诊断，重试只指向失败正文，复制包含整个可见结果", async () => {
  const platform = makePlatform();
  const retry = vi.fn();
  const unit = turn([
    header({
      origin: "backgroundResult",
      state: "failed",
      originMeta: {
        backgroundSource: "bash",
        workId: "audit-job",
        title: "后台审计",
      },
    }),
    tool({ rowId: 3, input: { file_path: "/workspace/audit.log" } }),
    text({
      rowId: 4,
      entityId: "failed-answer",
      state: "failed",
      text: "审计未完成。",
      actions: { canRetry: true },
    }),
    text({ rowId: 5, entityId: "audit-diagnostics", text: "日志仍保存在 audit.log。" }),
  ]);
  const { container } = renderWith(
    <ConversationTurnGroup unit={unit} context={makeContext()} onRetry={retry} />,
    platform.service,
  );
  expect(container.textContent).toContain("后台审计");
  expect(container.textContent).toContain("日志仍保存在 audit.log。");
  expect(get(container, '[data-row-id="3"]').textContent).toContain("audit.log");
  expect(container.querySelectorAll('[data-testid^="v4-retry-"]')).toHaveLength(1);
  expect(container.querySelector('[data-testid="v4-copy-5"]')).toBeNull();
  await click(get(container, '[data-testid="v4-retry-4"]'));
  expect(retry).toHaveBeenCalledExactlyOnceWith({ rowId: 4, entityId: "failed-answer" });
  await click(get(container, '[data-testid="v4-copy-4"]'));
  expect(platform.clipboard).toEqual(["审计未完成。\n\n日志仍保存在 audit.log。"]);
});

it.each(["userInput", "backgroundResult"] as const)(
  "%s 回合只为匹配的已验证演示文稿自动打开预览",
  async (origin) => {
    const path = "/workspace/releases/deck.pptx";
    const validation = Promise.withResolvers<string[]>();
    const onAutoOpenAssistantPptx = vi.fn();
    const platform = makePreviewPlatform();
    const services = makeServices({ fileService: { checkFilesExist: () => validation.promise } });
    const head = header(
      origin === "backgroundResult"
        ? {
            origin,
            originMeta: {
              backgroundSource: "workflow",
              workId: "produce-deck",
              title: "制作演示文稿",
            },
          }
        : { origin },
    );
    const answer = text({ rowId: 4, text: `已生成 [发布演示文稿](${path})。` });
    const tree = (state: "running" | "completedSuccess", targetTurn: string) =>
      providers(
        platform,
        services,
        <ConversationTurnGroup
          unit={turn([
            { ...head, state },
            { ...answer, state: state === "running" ? "streaming" : "complete" },
          ])}
          context={makeContext({
            onAutoOpenAssistantPptx,
            assistantPreviewPptxAutoOpenTarget: { turnId: targetTurn, key: "observed-completion" },
          })}
        />,
      );
    const { container, rerender } = render(tree("running", "turn-1"));
    expect(container.querySelector("[data-preview-card-title]")).toBeNull();
    rerender(tree("completedSuccess", "prior-turn"));
    expect(onAutoOpenAssistantPptx).not.toHaveBeenCalled();
    await act(async () => validation.resolve([path]));
    await until(() => expect(container.querySelector("[data-preview-card-title]")).not.toBeNull());
    expect(onAutoOpenAssistantPptx).not.toHaveBeenCalled();
    rerender(tree("completedSuccess", "turn-1"));
    expect(onAutoOpenAssistantPptx).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sources: [expect.objectContaining({ type: "file", path, workspacePath: "/workspace" })],
      }),
    );
    rerender(tree("completedSuccess", "turn-1"));
    expect(onAutoOpenAssistantPptx).toHaveBeenCalledTimes(1);
  },
);
