// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../support/render.js";
import {
  AssistantPreviewCards,
  buildAssistantPreviewCardFileSource,
  buildAssistantPreviewPptxAutoOpenRequest,
  shouldRenderAssistantPreviewCardAsFile,
  useAssistantPreviewCardValidation,
} from "../../../packages/ui/src/AssistantPreviewCards.js";
import type {
  AssistantPreviewCard,
  AssistantPreviewCardsAutoOpenRequest,
} from "../../../packages/ui/src/lib/assistantPreviewCards.js";
import type { CodeViewerSource } from "../../../packages/ui/src/lib/codeViewer.js";
import type { MessageFileLinkTarget } from "../../../packages/ui/src/components/ai-elements/message.js";
import { click, makePlatform, makeServices, polyfillRadix, providers, settle } from "./harness.js";

polyfillRadix();

afterEach(() => {
  vi.restoreAllMocks();
});

const webCard = (
  overrides: Partial<Extract<AssistantPreviewCard, { type: "website" }>> = {},
): AssistantPreviewCard => ({
  id: "web-1",
  type: "website",
  title: "示例站点",
  subtitleId: "chat.previewCards.website",
  url: "http://localhost:3000/page",
  ...overrides,
});

const mdCard = (path = "/ws/docs/report.md"): AssistantPreviewCard => ({
  id: `md:${path}`,
  type: "markdown",
  kind: "markdown",
  title: "report.md",
  subtitleId: "chat.previewCards.markdown",
  path,
});

const pdfCard = (path = "/ws/docs/report.pdf"): AssistantPreviewCard => ({
  id: `pdf:${path}`,
  type: "file",
  kind: "pdf",
  title: "report.pdf",
  subtitleId: "chat.previewCards.pdf",
  path,
});

const pptxCard = (path = "/ws/out/deck.pptx", title = "deck.pptx"): AssistantPreviewCard => ({
  id: `pptx:${path}`,
  type: "file",
  kind: "pptx",
  title,
  subtitleId: "chat.previewCards.pptx",
  path,
});

interface MountDeps {
  checkFilesExist?: (arg: { paths: string[] }) => Promise<string[]>;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  autoOpenPptxKey?: string;
  onAutoOpenPptx?: (request: AssistantPreviewCardsAutoOpenRequest) => void;
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

function mountCards(cards: AssistantPreviewCard[], deps: MountDeps = {}) {
  const platform = makePlatform();
  const checkFilesExist =
    deps.checkFilesExist ?? vi.fn(async ({ paths }: { paths: string[] }) => paths);
  const services = makeServices({ fileService: { checkFilesExist } });
  function build(nextCards: AssistantPreviewCard[], nextDeps: MountDeps = deps) {
    return providers(
      platform,
      services,
      <AssistantPreviewCards
        cards={nextCards}
        workspacePath={nextDeps.workspacePath ?? "/ws"}
        workspaceIdentity={nextDeps.workspaceIdentity}
        workspaceRemoteSessionId={nextDeps.workspaceRemoteSessionId}
        onOpenBrowserUrl={nextDeps.onOpenBrowserUrl}
        onOpenFileLink={nextDeps.onOpenFileLink}
        onOpenCodeViewer={nextDeps.onOpenCodeViewer}
        autoOpenPptxKey={nextDeps.autoOpenPptxKey}
        onAutoOpenPptx={nextDeps.onAutoOpenPptx}
      />,
    );
  }
  const view = render(build(cards));
  return {
    view,
    container: view.container,
    platform,
    checkFilesExist,
    rerenderCards: (nextCards: AssistantPreviewCard[], nextDeps?: MountDeps) =>
      view.rerender(build(nextCards, nextDeps ?? deps)),
    rerenderDeps: (nextDeps: MountDeps) => view.rerender(build(cards, nextDeps)),
  };
}

function cardTitles(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>("[data-preview-card-title]")].map(
    (node) => node.getAttribute("data-preview-card-title") ?? "",
  );
}

function wholeCardButton(container: HTMLElement, title: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === `打开 ${title}`,
  );
  if (!button) throw new Error(`找不到整卡按钮「打开 ${title}」`);
  return button;
}

describe("AssistantPreviewCards 渲染（stat-free 网站卡）", () => {
  it("网站卡免 stat 立即渲染：标题、副标题、整卡按钮标签齐全", async () => {
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) => paths);
    const { container, view } = mountCards([webCard()], { checkFilesExist });
    expect(cardTitles(container)).toEqual(["示例站点"]);
    expect(container.textContent).toContain("网站");
    expect(wholeCardButton(container, "示例站点")).not.toBeNull();
    expect(checkFilesExist).not.toHaveBeenCalled();
    view.unmount();
  });

  it("无效网站 URL 被过滤（stat-free 路径只留合法 URL）", () => {
    const bad = webCard({ id: "bad", title: "坏链接", url: "notaurl" });
    const { container, view } = mountCards([bad]);
    expect(cardTitles(container)).toEqual([]);
    view.unmount();
  });

  it("点击整卡走浏览器打开；点击卡内打开按钮走同一动作且不重复", async () => {
    const onOpenBrowserUrl = vi.fn();
    const { container, view } = mountCards([webCard()], { onOpenBrowserUrl });
    click(wholeCardButton(container, "示例站点"));
    expect(onOpenBrowserUrl).toHaveBeenCalledTimes(1);
    expect(onOpenBrowserUrl).toHaveBeenCalledWith("http://localhost:3000/page");
    const openButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "打开",
    );
    if (!openButton) throw new Error("找不到打开按钮");
    click(openButton);
    expect(onOpenBrowserUrl).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it("无浏览器回调时整卡与打开按钮都禁用", () => {
    const { container, view } = mountCards([webCard()]);
    expect(wholeCardButton(container, "示例站点").disabled).toBe(true);
    const openButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.trim() === "打开",
    );
    expect(openButton?.disabled).toBe(true);
    view.unmount();
  });
});

describe("AssistantPreviewCards 文件卡 stat 校验", () => {
  it("stat 完成前不渲染，完成后只显示存在的文件卡", async () => {
    const gate = Promise.withResolvers<string[]>();
    const checkFilesExist = vi.fn(() => gate.promise);
    const { container, view } = mountCards([mdCard(), pdfCard()], { checkFilesExist });
    expect(cardTitles(container)).toEqual([]);
    expect(checkFilesExist).toHaveBeenCalledWith({
      paths: ["/ws/docs/report.md", "/ws/docs/report.pdf"],
    });
    await act(async () => {
      gate.resolve(["/ws/docs/report.md"]);
    });
    await settle(30);
    expect(cardTitles(container)).toEqual(["report.md"]);
    expect(container.textContent).toContain("文档 · MD");
    view.unmount();
  });

  it("stat 失败时整体不渲染卡片（不展示未校验文件）", async () => {
    const checkFilesExist = vi.fn(async () => {
      throw new Error("host down");
    });
    const { container, view } = mountCards([mdCard()], { checkFilesExist });
    await settle(40);
    expect(cardTitles(container)).toEqual([]);
    view.unmount();
  });

  it("文件卡点击优先 onOpenCodeViewer 并带 workspace scope", async () => {
    const onOpenCodeViewer = vi.fn();
    const onOpenFileLink = vi.fn();
    // 不传 workspaceRemoteSessionId：传了会走断开替身使 stat 必然失败（见远程 scope 用例）。
    const { container, view } = mountCards([mdCard()], {
      onOpenCodeViewer,
      onOpenFileLink,
      workspaceIdentity: "ws-9",
    });
    await settle(40);
    click(wholeCardButton(container, "report.md"));
    expect(onOpenCodeViewer).toHaveBeenCalledTimes(1);
    expect(onOpenCodeViewer).toHaveBeenCalledWith({
      type: "file",
      title: "report.md",
      path: "/ws/docs/report.md",
      workspacePath: "/ws",
      workspaceIdentity: "ws-9",
    });
    expect(onOpenFileLink).not.toHaveBeenCalled();
    view.unmount();
  });

  it("无 onOpenCodeViewer 时回退 onOpenFileLink 且不重复触发 code viewer", async () => {
    const onOpenFileLink = vi.fn();
    const { container, view } = mountCards([pdfCard()], {
      onOpenFileLink,
    });
    await settle(40);
    click(wholeCardButton(container, "report.pdf"));
    expect(onOpenFileLink).toHaveBeenCalledTimes(1);
    expect(onOpenFileLink).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/ws/docs/report.pdf", label: "report.pdf" }),
    );
    view.unmount();
  });

  it("混合卡片：网站卡随文件 stat 一起等待，全部校验后一次发布", async () => {
    const gate = Promise.withResolvers<string[]>();
    const checkFilesExist = vi.fn(() => gate.promise);
    const { container, view } = mountCards([webCard(), mdCard()], { checkFilesExist });
    expect(cardTitles(container)).toEqual([]);
    await act(async () => {
      gate.resolve(["/ws/docs/report.md"]);
    });
    await settle(30);
    expect(cardTitles(container)).toEqual(["示例站点", "report.md"]);
    view.unmount();
  });

  it("超过可见上限时只渲染前 10 张已校验卡", async () => {
    const cards = Array.from({ length: 12 }, (_, index) => mdCard(`/ws/f${index}.md`)).map(
      (card, index) => (card.type === "markdown" ? { ...card, title: `f${index}.md` } : card),
    );
    const { container, view } = mountCards(cards);
    await settle(40);
    expect(cardTitles(container)).toHaveLength(10);
    expect(cardTitles(container).at(-1)).toBe("f9.md");
    view.unmount();
  });

  it("候选超过 15 时只对前 15 个路径做 stat", async () => {
    const cards = Array.from({ length: 20 }, (_, index) => mdCard(`/ws/g${index}.md`));
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) => paths);
    const { view } = mountCards(cards, { checkFilesExist });
    await settle(40);
    const probed = checkFilesExist.mock.calls[0]?.[0]?.paths ?? [];
    expect(probed).toHaveLength(15);
    expect(probed.at(-1)).toBe("/ws/g14.md");
    view.unmount();
  });

  it("内容相同但引用不同的 cards 数组不重复 stat（签名去重）", async () => {
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) => paths);
    const { view, rerenderCards } = mountCards([mdCard()], { checkFilesExist });
    await settle(40);
    expect(checkFilesExist).toHaveBeenCalledTimes(1);
    rerenderCards([mdCard()]);
    await settle(40);
    expect(checkFilesExist).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("cards 内容变化后重新 stat 并发布新结果", async () => {
    const { container, view, rerenderCards } = mountCards([mdCard("/ws/old.md")]);
    await settle(40);
    expect(container.textContent).toContain("report.md");
    rerenderCards([pdfCard("/ws/new.pdf")]);
    await settle(40);
    expect(cardTitles(container)).toEqual(["report.pdf"]);
    view.unmount();
  });
});

describe("AssistantPreviewCards PPTX 自动打开", () => {
  it("settled 且有可见 PPTX 时以一次性 key 调 onAutoOpenPptx，sources 带 scope", async () => {
    const onAutoOpenPptx = vi.fn();
    const { view } = mountCards([mdCard(), pptxCard()], {
      onAutoOpenPptx,
      autoOpenPptxKey: "turn-1",
      workspaceIdentity: "ws-9",
    });
    await settle(50);
    expect(onAutoOpenPptx).toHaveBeenCalledTimes(1);
    const request = onAutoOpenPptx.mock.calls[0]?.[0];
    expect(request?.sources).toEqual([
      {
        type: "file",
        title: "deck.pptx",
        path: "/ws/out/deck.pptx",
        workspacePath: "/ws",
        workspaceIdentity: "ws-9",
      },
    ]);
    // key 包含 baseKey，同一 turn 重渲染不应重复调用。
    await settle(50);
    expect(onAutoOpenPptx).toHaveBeenCalledTimes(1);
    view.unmount();
    void request;
  });

  it("stat 未完成前不自动打开；完成后才打开", async () => {
    const gate = Promise.withResolvers<string[]>();
    const onAutoOpenPptx = vi.fn();
    const { view } = mountCards([pptxCard()], {
      checkFilesExist: () => gate.promise,
      onAutoOpenPptx,
      autoOpenPptxKey: "turn-2",
    });
    await settle(40);
    expect(onAutoOpenPptx).not.toHaveBeenCalled();
    await act(async () => {
      gate.resolve(["/ws/out/deck.pptx"]);
    });
    await settle(40);
    expect(onAutoOpenPptx).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("PPTX 文件不存在（stat 未通过）时不自动打开", async () => {
    const onAutoOpenPptx = vi.fn();
    const { view } = mountCards([pptxCard()], {
      checkFilesExist: async () => [],
      onAutoOpenPptx,
      autoOpenPptxKey: "turn-3",
    });
    await settle(50);
    expect(onAutoOpenPptx).not.toHaveBeenCalled();
    view.unmount();
  });

  it("无 autoOpenPptxKey 时即使有 PPTX 也不自动打开", async () => {
    const onAutoOpenPptx = vi.fn();
    const { view } = mountCards([pptxCard()], { onAutoOpenPptx });
    await settle(50);
    expect(onAutoOpenPptx).not.toHaveBeenCalled();
    view.unmount();
  });

  it("无 PPTX 卡时不触发自动打开", async () => {
    const onAutoOpenPptx = vi.fn();
    const { view } = mountCards([mdCard()], {
      onAutoOpenPptx,
      autoOpenPptxKey: "turn-4",
    });
    await settle(50);
    expect(onAutoOpenPptx).not.toHaveBeenCalled();
    view.unmount();
  });
});

describe("预览卡纯函数", () => {
  it("shouldRenderAssistantPreviewCardAsFile：https 网站为 false，file:// 与文件卡为 true", () => {
    expect(shouldRenderAssistantPreviewCardAsFile(webCard())).toBe(false);
    expect(
      shouldRenderAssistantPreviewCardAsFile(
        webCard({ url: "file:///ws/page.html", filePath: "/ws/page.html" }),
      ),
    ).toBe(true);
    expect(shouldRenderAssistantPreviewCardAsFile(mdCard())).toBe(true);
    expect(shouldRenderAssistantPreviewCardAsFile(pdfCard())).toBe(true);
  });

  it("buildAssistantPreviewCardFileSource 按 scope 拼装，缺省字段省略", () => {
    const card = mdCard();
    if (card.type === "website") throw new Error("类型错误");
    expect(buildAssistantPreviewCardFileSource(card, {})).toEqual({
      type: "file",
      title: "report.md",
      path: "/ws/docs/report.md",
    });
    expect(
      buildAssistantPreviewCardFileSource(card, {
        workspacePath: "/ws",
        workspaceIdentity: "id-1",
        workspaceRemoteSessionId: "r-1",
      }),
    ).toEqual({
      type: "file",
      title: "report.md",
      path: "/ws/docs/report.md",
      workspacePath: "/ws",
      workspaceIdentity: "id-1",
      workspaceRemoteSessionId: "r-1",
    });
    // 空字符串 scope 按缺省省略。
    expect(
      buildAssistantPreviewCardFileSource(card, { workspacePath: "", workspaceIdentity: "" }),
    ).toEqual({ type: "file", title: "report.md", path: "/ws/docs/report.md" });
  });

  it("buildAssistantPreviewPptxAutoOpenRequest 无 PPTX 返回 null", () => {
    expect(buildAssistantPreviewPptxAutoOpenRequest([], "k", {})).toBeNull();
    expect(buildAssistantPreviewPptxAutoOpenRequest([mdCard(), webCard()], "k", {})).toBeNull();
  });

  it("buildAssistantPreviewPptxAutoOpenRequest 只收集 PPTX 并把签名并入 key", () => {
    const request = buildAssistantPreviewPptxAutoOpenRequest(
      [mdCard(), pptxCard(), pptxCard("/ws/out/other.pptx", "other.pptx")],
      "turn-key",
      { workspacePath: "/ws" },
    );
    expect(request?.sources.map((source) => source.path)).toEqual([
      "/ws/out/deck.pptx",
      "/ws/out/other.pptx",
    ]);
    const changed = buildAssistantPreviewPptxAutoOpenRequest(
      [pptxCard("/ws/out/deck.pptx", "改名.pptx")],
      "turn-key",
      {},
    );
    expect(changed?.key).not.toBe(request?.key);
    expect(request?.key).toContain("turn-key");
  });

  it("同 baseKey 下不同卡片集合得到不同一次性 key（晚到候选不冒充已消费结果）", () => {
    const first = buildAssistantPreviewPptxAutoOpenRequest([pptxCard()], "base", {});
    const second = buildAssistantPreviewPptxAutoOpenRequest(
      [pptxCard(), pptxCard("/ws/out/b.pptx", "b.pptx")],
      "base",
      {},
    );
    expect(first?.key).not.toBe(second?.key);
    const again = buildAssistantPreviewPptxAutoOpenRequest([pptxCard()], "base", {});
    expect(again?.key).toBe(first?.key);
  });
});

describe("useAssistantPreviewCardValidation hook", () => {
  interface ValidationShape {
    visibleCards: AssistantPreviewCard[];
    settled: boolean;
  }

  function mountValidation(
    cards: AssistantPreviewCard[],
    checkFilesExist: (arg: { paths: string[] }) => Promise<string[]>,
    scope: { workspacePath?: string; workspaceRemoteSessionId?: string } = {},
  ) {
    const services = makeServices({ fileService: { checkFilesExist } });
    const holder: { current: ValidationShape | null } = { current: null };
    function Probe({ current }: { current: AssistantPreviewCard[] }) {
      holder.current = useAssistantPreviewCardValidation(current, scope);
      return null;
    }
    const view = render(providers(makePlatform(), services, <Probe current={cards} />));
    return {
      view,
      holder,
      rerender: (next: AssistantPreviewCard[]) =>
        view.rerender(providers(makePlatform(), services, <Probe current={next} />)),
    };
  }

  it("网站卡 stat-free：同步 settled，仅留合法 URL", () => {
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) => paths);
    const good = webCard();
    const bad = webCard({ id: "bad", url: "javascript:alert(1)" });
    const { holder, view } = mountValidation([good, bad], checkFilesExist);
    expect(holder.current?.settled).toBe(true);
    expect(holder.current?.visibleCards).toEqual([good]);
    expect(checkFilesExist).not.toHaveBeenCalled();
    view.unmount();
  });

  it("文件卡：未 settled 前 visible 为空，settle 后按存在过滤", async () => {
    const gate = Promise.withResolvers<string[]>();
    const checkFilesExist = vi.fn(() => gate.promise);
    const { holder, view } = mountValidation([mdCard(), pdfCard()], checkFilesExist);
    expect(holder.current?.settled).toBe(false);
    expect(holder.current?.visibleCards).toEqual([]);
    await act(async () => {
      gate.resolve(["/ws/docs/report.pdf"]);
    });
    await settle(30);
    expect(holder.current?.settled).toBe(true);
    expect(holder.current?.visibleCards.map((card) => card.title)).toEqual(["report.pdf"]);
    view.unmount();
  });

  it("stat 拒绝：settled=true 且 visible 为空，不抛错", async () => {
    const { holder, view } = mountValidation([mdCard()], async () => {
      throw new Error("down");
    });
    await settle(40);
    expect(holder.current).toEqual({ visibleCards: [], settled: true });
    view.unmount();
  });

  it("file:// 网站卡按文件校验：stat 不通过则不可见", async () => {
    const card = webCard({
      url: "file:///ws/page.html",
      filePath: "/ws/page.html",
      title: "page.html",
    });
    const { holder, view } = mountValidation([card], async () => []);
    await settle(40);
    expect(holder.current?.settled).toBe(true);
    expect(holder.current?.visibleCards).toEqual([]);
    view.unmount();
  });

  it("file:// 网站卡 stat 通过时可见", async () => {
    const card = webCard({
      url: "file:///ws/page.html",
      filePath: "/ws/page.html",
      title: "page.html",
    });
    const { holder, view } = mountValidation([card], async () => ["/ws/page.html"]);
    await settle(40);
    expect(holder.current?.visibleCards).toEqual([card]);
    view.unmount();
  });

  it("切换到远程 scope（workspaceRemoteSessionId 变化）时旧校验结果不复用", async () => {
    const checkFilesExist = vi.fn(async ({ paths }: { paths: string[] }) => paths);
    const first = mountValidation([mdCard()], checkFilesExist, { workspacePath: "/ws" });
    await settle(40);
    expect(first.holder.current?.visibleCards).toHaveLength(1);
    const services = makeServices({ fileService: { checkFilesExist } });
    const holder2: { current: ValidationShape | null } = { current: null };
    function Probe2() {
      holder2.current = useAssistantPreviewCardValidation([mdCard()], {
        workspacePath: "/ws",
        workspaceRemoteSessionId: "remote-1",
      });
      return null;
    }
    const view2 = render(providers(makePlatform(), services, <Probe2 />));
    // 远程未就绪（断开替身）时 stat 会拒绝 → settled 但不可见；不会显示本地旧结果。
    await settle(40);
    expect(holder2.current?.visibleCards).toEqual([]);
    first.view.unmount();
    view2.unmount();
  });

  it("卸载后晚到结果不发布（无报错）", async () => {
    const gate = Promise.withResolvers<string[]>();
    const { holder, view } = mountValidation([mdCard()], () => gate.promise);
    view.unmount();
    await act(async () => {
      gate.resolve(["/ws/docs/report.md"]);
    });
    await settle(20);
    expect(holder.current?.visibleCards).toEqual([]);
  });
});
