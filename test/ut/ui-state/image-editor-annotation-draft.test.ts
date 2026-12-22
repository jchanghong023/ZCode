import { describe, expect, it } from "bun:test";
import {
  commitAnnotationDraft,
  type Annotation,
} from "../../../packages/ui/src/image-preview-editor/geometry.js";

function annotation(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: "box",
    tool: "rectangle",
    points: [
      { x: 10, y: 10 },
      { x: 40, y: 50 },
    ],
    color: "#ef4444",
    width: 2,
    ...overrides,
  };
}

describe("commitAnnotationDraft", () => {
  it("点击不拖动的零尺寸图形不进入历史", () => {
    expect(commitAnnotationDraft([], annotation({ points: [{ x: 5, y: 5 }] }), false)).toBeNull();
  });

  it("选择模式未移动的标注不产生空撤销步", () => {
    const existing = annotation();
    expect(commitAnnotationDraft([existing], { ...existing }, true)).toBeNull();
  });

  it("可见图形与真实位移仍写入历史", () => {
    const box = annotation();
    expect(commitAnnotationDraft([], box, false)).toEqual([box]);
    const moved = annotation({
      points: [
        { x: 20, y: 10 },
        { x: 50, y: 50 },
      ],
    });
    expect(commitAnnotationDraft([box], moved, true)).toEqual([moved]);
  });

  it("单点画笔保留可见圆点", () => {
    const dot = annotation({ tool: "pen", points: [{ x: 1, y: 2 }] });
    expect(commitAnnotationDraft([], dot, false)).toEqual([dot]);
  });
});
