// @vitest-environment jsdom
import { describe, expect, it } from "bun:test";
import { render } from "../support/render.js";
import {
  ArtifactDetail,
  ArtifactKindIcon,
  type ArtifactLabels,
} from "../../../packages/ui/src/app-shell/workflow-artifacts/artifactPresentation.js";
import { polyfillDom, wrapIntl } from "./harness.js";

polyfillDom();

const labels: ArtifactLabels = { itemsCount: (count) => `${count} items` };

describe("ArtifactKindIcon", () => {
  it.each(["file", "chart", "table", "metrics", "board"] as const)(
    "renders a decorative svg icon for the %s kind",
    (kind) => {
      const { container } = render(wrapIntl(<ArtifactKindIcon kind={kind} className="size-4" />));
      const icon = container.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(icon?.getAttribute("class")).toContain("size-4");
      expect(container.querySelector("img")).toBeNull();
    },
  );

  it("renders the markdown file icon image with the given class", () => {
    const { container } = render(
      wrapIntl(<ArtifactKindIcon kind="markdown" className="size-3.5" />),
    );
    const img = container.querySelector<HTMLImageElement>("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBeTruthy();
    expect(img?.className).toContain("size-3.5");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("renders distinct icons per kind", () => {
    const markupFor = (kind: "chart" | "table" | "metrics" | "board" | "file") => {
      const { container } = render(wrapIntl(<ArtifactKindIcon kind={kind} />));
      return container.innerHTML;
    };
    const all = [
      markupFor("chart"),
      markupFor("table"),
      markupFor("metrics"),
      markupFor("board"),
      markupFor("file"),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("ArtifactDetail", () => {
  it("shows file type badge and size for a file artifact", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "file", bytes: 4096, contentType: "application/pdf" }}
          labels={labels}
        />,
      ),
    );
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-badge']")?.textContent,
    ).toBe("PDF");
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-bytes']")?.textContent,
    ).toBe("4.0 KB");
    expect(container.textContent).toContain("·");
  });

  it("shows only the size for markdown documents without a badge", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "markdown", bytes: 512, contentType: "text/markdown" }}
          labels={labels}
        />,
      ),
    );
    expect(container.querySelector("[data-testid='workflow-run-artifact-badge']")).toBeNull();
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-bytes']")?.textContent,
    ).toBe("512 B");
  });

  it("omits the badge when the subtype is too long to abbreviate", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "file", bytes: 2048, contentType: "application/x-very-long-type-name" }}
          labels={labels}
        />,
      ),
    );
    expect(container.querySelector("[data-testid='workflow-run-artifact-badge']")).toBeNull();
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-bytes']")?.textContent,
    ).toBe("2.0 KB");
  });

  it("renders nothing for a file without byte size", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "file", contentType: "application/pdf" }}
          labels={labels}
        />,
      ),
    );
    expect(container.textContent).toBe("");
  });

  it("renders an empty size slot for an invalid negative byte count", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "file", bytes: -1, contentType: "application/pdf" }}
          labels={labels}
        />,
      ),
    );
    // bytes 存在但不可展示：仍保留字节槽位，只是文本为空（不伪造 0 B）
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-bytes']")?.textContent,
    ).toBe("");
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-badge']")?.textContent,
    ).toBe("PDF");
  });

  it.each(["chart", "table", "metrics", "board"] as const)(
    "shows the fed item count for the preset %s kind instead of bytes",
    (kind) => {
      const { container } = render(
        wrapIntl(
          <ArtifactDetail artifact={{ kind, itemCount: 12, bytes: 9999 }} labels={labels} />,
        ),
      );
      expect(
        container.querySelector("[data-testid='workflow-run-artifact-items']")?.textContent,
      ).toBe("12 items");
      expect(container.querySelector("[data-testid='workflow-run-artifact-bytes']")).toBeNull();
    },
  );

  it("renders nothing for a preset kind whose item count is unknown", () => {
    const { container } = render(
      wrapIntl(<ArtifactDetail artifact={{ kind: "chart" }} labels={labels} />),
    );
    expect(container.textContent).toBe("");
  });

  it("keeps the badge for parameterized content types", () => {
    const { container } = render(
      wrapIntl(
        <ArtifactDetail
          artifact={{ kind: "file", bytes: 100, contentType: "text/plain; charset=utf-8" }}
          labels={labels}
        />,
      ),
    );
    expect(
      container.querySelector("[data-testid='workflow-run-artifact-badge']")?.textContent,
    ).toBe("TXT");
  });
});
