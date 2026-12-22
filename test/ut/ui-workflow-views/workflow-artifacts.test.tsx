// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import {
  WorkflowArtifactPill,
  type ArtifactPillData,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowArtifactPill.js";
import { WorkflowArtifactStrip } from "../../../packages/ui/src/components/workflow-timeline/WorkflowArtifactStrip.js";
import { ArtifactSheetGlyph } from "../../../packages/ui/src/components/workflow-timeline/WorkflowArtifactTile.js";
import { render } from "../support/render.js";
import { click, intl } from "./fixtures.js";

const files = (n: number): ArtifactPillData[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `a${i + 1}`,
    kind: "file" as const,
    title: `文件${i + 1}`,
  }));

describe("WorkflowArtifactPill", () => {
  it("没给 onOpen 时是禁用按钮：标题、种类 tooltip 在，点它不触发回调", () => {
    const onOpen = vi.fn();
    const { container } = render(
      intl(<WorkflowArtifactPill artifact={{ id: "a1", kind: "file", title: "报告" }} />),
    );
    const pill = container.querySelector(
      "[data-testid='workflow-artifact-pill']",
    ) as HTMLButtonElement;
    expect(pill.disabled).toBe(true);
    expect(pill.getAttribute("data-artifact-open")).toBeNull();
    expect(pill.getAttribute("title")).toContain("报告");
    click(pill);
    expect(onOpen).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid='workflow-artifact-pill-open']")).toBeNull();
  });

  it("给了 onOpen 时可点：回调收到 artifact id，aria-label 带「打开」与标题", () => {
    const onOpen = vi.fn();
    const { container } = render(
      intl(
        <WorkflowArtifactPill
          artifact={{ id: "a1", kind: "markdown", title: "纪要" }}
          onOpen={onOpen}
        />,
      ),
    );
    const pill = container.querySelector("[data-testid='workflow-artifact-pill']")!;
    expect(pill.getAttribute("data-artifact-open")).toBe("true");
    expect(pill.getAttribute("aria-label")).toContain("纪要");
    click(pill);
    expect(onOpen).toHaveBeenCalledWith("a1");
  });

  it("版本尾槽：v1 不写、v2 起写 v2 且 title 是「第 2 版」；rerender 到 v3 尾槽跟新", () => {
    const view = render(
      intl(
        <WorkflowArtifactPill artifact={{ id: "a1", kind: "file", title: "报告", version: 1 }} />,
      ),
    );
    expect(
      view.container.querySelector("[data-testid='workflow-run-artifact-version']"),
    ).toBeNull();
    view.rerender(
      intl(
        <WorkflowArtifactPill artifact={{ id: "a1", kind: "file", title: "报告", version: 2 }} />,
      ),
    );
    const version = view.container.querySelector("[data-testid='workflow-run-artifact-version']")!;
    expect(version.textContent).toBe("v2");
    expect(version.getAttribute("title")).toContain("第 2 版");
    expect(
      view.container
        .querySelector("[data-testid='workflow-artifact-pill']")
        ?.getAttribute("data-artifact-version"),
    ).toBe("2");
  });

  it("无 title 时退回 id 显示；truncateTitle 时标题截到 24 字加省略号、tooltip 保留全名", () => {
    const long = "很长的标题".repeat(10);
    const { container } = render(
      intl(
        <WorkflowArtifactPill artifact={{ id: "a1", kind: "file", title: long }} truncateTitle />,
      ),
    );
    const pill = container.querySelector("[data-testid='workflow-artifact-pill']")!;
    expect(pill.textContent).toContain("…");
    expect(pill.getAttribute("title")).toContain(long.slice(0, 10));
    const untitled = render(
      intl(<WorkflowArtifactPill artifact={{ id: "only-id", kind: "chart" }} />),
    );
    expect(untitled.container.textContent).toContain("only-id");
  });

  it("link 变体是行内链接样式：版本写全名「第 N 版」、没回调时禁用", () => {
    const onOpen = vi.fn();
    const disabled = render(
      intl(
        <WorkflowArtifactPill
          artifact={{ id: "a1", kind: "file", title: "报告", version: 3 }}
          variant="link"
        />,
      ),
    );
    const link = disabled.container.querySelector(
      "[data-testid='workflow-artifact-pill']",
    ) as HTMLButtonElement;
    expect(link.disabled).toBe(true);
    expect(link.textContent).toContain("第 3 版");
    const enabled = render(
      intl(
        <WorkflowArtifactPill
          artifact={{ id: "a1", kind: "file", title: "报告" }}
          onOpen={onOpen}
          variant="link"
        />,
      ),
    );
    click(enabled.container.querySelector("[data-testid='workflow-artifact-pill']")!);
    expect(onOpen).toHaveBeenCalledWith("a1");
  });

  it("detail 附属信息画在名字之后；title prop 覆盖默认 tooltip", () => {
    const { container } = render(
      intl(
        <WorkflowArtifactPill
          artifact={{ id: "a1", kind: "file", title: "报告" }}
          detail={<span>PDF · 1.2 MB</span>}
          title="自定义提示"
        />,
      ),
    );
    expect(container.textContent).toContain("PDF · 1.2 MB");
    expect(
      container.querySelector("[data-testid='workflow-artifact-pill']")?.getAttribute("title"),
    ).toBe("自定义提示");
  });
});

describe("WorkflowArtifactStrip", () => {
  it("空清单渲染为空", () => {
    const { container } = render(intl(<WorkflowArtifactStrip artifacts={[]} />));
    expect(container.textContent).toBe("");
  });

  it("至多摆三枚，其余折成「+N」", () => {
    const { container } = render(intl(<WorkflowArtifactStrip artifacts={files(5)} />));
    expect(container.querySelectorAll("[data-testid='workflow-artifact-pill']")).toHaveLength(3);
    expect(container.textContent).toContain("+2");
  });

  it("truncated 时尾巴写「…」不报数", () => {
    const { container } = render(intl(<WorkflowArtifactStrip artifacts={files(3)} truncated />));
    expect(container.querySelectorAll("[data-testid='workflow-artifact-pill']")).toHaveLength(3);
    expect(container.textContent).toContain("…");
  });

  it("点产物药丸只开产物、不冒泡给外层可点区域；点条的空白处才冒泡", () => {
    const hostClick = vi.fn();
    const onOpenArtifact = vi.fn();
    const { container } = render(
      intl(
        <div onClick={hostClick}>
          <WorkflowArtifactStrip artifacts={files(2)} onOpenArtifact={onOpenArtifact} />
        </div>,
      ),
    );
    const pill = container.querySelector("[data-testid='workflow-artifact-pill']")!;
    click(pill);
    expect(onOpenArtifact).toHaveBeenCalledWith("a1");
    expect(hostClick).not.toHaveBeenCalled();
    // 空白处（条本身）点击冒泡给宿主折叠开关
    const strip = container.querySelector("[data-testid='workflow-artifact-pill']")!.parentElement!;
    click(strip);
    expect(hostClick).toHaveBeenCalled();
  });

  it("禁用的产物药丸点击也不冒泡（jsdom 会把 click 派到祖先，组件双边一致地拦下）", () => {
    const hostClick = vi.fn();
    const { container } = render(
      intl(
        <div onClick={hostClick}>
          <WorkflowArtifactStrip artifacts={files(1)} />
        </div>,
      ),
    );
    click(container.querySelector("[data-testid='workflow-artifact-pill']")!);
    expect(hostClick).not.toHaveBeenCalled();
  });
});

describe("ArtifactSheetGlyph", () => {
  it("无 badge 时只有纸面；有 badge 时画扩展名徽字", () => {
    const plain = render(intl(<ArtifactSheetGlyph />));
    expect(plain.container.querySelector("[data-testid='workflow-artifact-sheet']")).not.toBeNull();
    expect(
      plain.container.querySelector("[data-testid='workflow-artifact-sheet-badge']"),
    ).toBeNull();
    const badged = render(intl(<ArtifactSheetGlyph badge="PDF" />));
    expect(
      badged.container.querySelector("[data-testid='workflow-artifact-sheet-badge']")?.textContent,
    ).toBe("PDF");
  });
});
