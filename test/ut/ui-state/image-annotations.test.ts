// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "bun:test";
import {
  AnnotationLayer,
  AnnotationShape,
  exportAnnotatedImage,
} from "../../../packages/ui/src/image-preview-editor/annotations.js";
import type { Annotation } from "../../../packages/ui/src/image-preview-editor/geometry.js";

function annotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: "a1",
    tool: "rectangle",
    points: [
      { x: 30, y: 40 },
      { x: 10, y: 80 },
    ],
    color: "#ef4444",
    width: 3,
    ...overrides,
  };
}

const shape = (value: Annotation) =>
  renderToStaticMarkup(createElement(AnnotationShape, { annotation: value }));

describe("AnnotationShape rendering", () => {
  it("normalizes a rectangle drawn bottom-right to top-left into positive width/height", () => {
    expect(shape(annotation())).toBe('<rect x="10" y="40" width="20" height="40"></rect>');
  });

  it("centers an ellipse on the drag box", () => {
    expect(shape(annotation({ tool: "ellipse" }))).toBe(
      '<ellipse cx="20" cy="60" rx="10" ry="20"></ellipse>',
    );
  });

  it("renders the arrow shaft from start to end with a backward head", () => {
    const html = shape(
      annotation({
        tool: "arrow",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        width: 2,
      }),
    );
    expect(html).toContain('d="M0,0 L10,0 ');
    expect(html).toContain("L10,0");
    // 箭头头部两翼必须落在终点后方（x < 10）且上下张开。
    const d = /d="([^"]+)"/.exec(html)?.[1] ?? "";
    const wingXs = [...d.matchAll(/([\d.]+),(-?[\d.]+)/g)].map((match) => Number(match[1]));
    // 前两点是轴身 (0,0)->(10,0)，其余两个 x 即箭头两翼。
    expect(wingXs.slice(2).filter((x) => x < 10)).toHaveLength(2);
  });

  it("renders text at the first point with size scaled from the stroke width", () => {
    const html = shape(
      annotation({ tool: "text", points: [{ x: 7, y: 9 }], width: 2, text: "看这里" }),
    );
    expect(html).toContain('<text x="7" y="9"');
    expect(html).toContain('font-size="12"');
    expect(html).toContain(">看这里</text>");
  });

  it("renders a single-point pen mark as a filled dot and multi-point strokes as a polyline", () => {
    expect(shape(annotation({ tool: "pen", points: [{ x: 4, y: 5 }], width: 4 }))).toBe(
      '<circle cx="4" cy="5" r="2" fill="#ef4444" stroke="none"></circle>',
    );
    expect(
      shape(
        annotation({
          tool: "pen",
          points: [
            { x: 1, y: 1 },
            { x: 2, y: 3 },
            { x: 4, y: 3 },
          ],
        }),
      ),
    ).toBe('<polyline points="1,1 2,3 4,3"></polyline>');
  });
});

describe("AnnotationLayer selection chrome", () => {
  const layer = (selected: string | null) =>
    renderToStaticMarkup(createElement(AnnotationLayer, { annotations: [annotation()], selected }));

  it("shows no selection box when nothing is selected", () => {
    const html = layer(null);
    expect(html).toContain('data-annotation-id="a1"');
    expect(html).not.toContain("data-selection");
  });

  it("pads the dashed selection box around the annotation bounds by twice the stroke width", () => {
    const html = layer("a1");
    expect(html).toContain('data-selection=""');
    // 边界 x∈[10,30] y∈[40,80]，pad=6 → x=4 y=34，宽高至少 12 且为边界跨度+12。
    expect(html).toContain('x="4"');
    expect(html).toContain('y="34"');
    expect(html).toContain('width="32"');
    expect(html).toContain('height="52"');
    expect(html).toContain('stroke-dasharray="4 4"');
  });

  it("does not mark other annotations as selected", () => {
    const html = renderToStaticMarkup(
      createElement(AnnotationLayer, {
        annotations: [annotation(), annotation({ id: "a2" })],
        selected: "a2",
      }),
    );
    expect(html.match(/data-selection/g)).toHaveLength(1);
    expect(html).toContain('data-annotation-id="a2"');
  });
});

describe("exportAnnotatedImage guards", () => {
  function imageStub(naturalWidth: number, naturalHeight: number): HTMLImageElement {
    const image: unknown = { naturalWidth, naturalHeight };
    return image as HTMLImageElement;
  }

  const overlay = () => document.createElementNS("http://www.w3.org/2000/svg", "svg");

  it("rejects images without natural dimensions instead of producing a blank export", async () => {
    await expect(exportAnnotatedImage(imageStub(0, 0), overlay(), "shot.png")).rejects.toThrow(
      "Image dimensions exceed the export limit",
    );
    await expect(exportAnnotatedImage(imageStub(100, 0), overlay(), "shot.png")).rejects.toThrow(
      "Image dimensions exceed the export limit",
    );
  });

  it("rejects oversized images beyond the rasterization limit before touching the canvas", async () => {
    await expect(
      exportAnnotatedImage(imageStub(10_000, 10_000), overlay(), "shot.png"),
    ).rejects.toThrow("Image dimensions exceed the export limit");
  });
});
