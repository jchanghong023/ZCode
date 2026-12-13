export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Transform {
  scale: number;
  offset: Point;
}
export interface History<T> {
  past: T[][];
  present: T[];
  future: T[][];
}
export type AnnotationTool = "select" | "pen" | "text" | "rectangle" | "ellipse" | "arrow";
export interface Annotation {
  id: string;
  tool: Exclude<AnnotationTool, "select">;
  points: Point[];
  color: string;
  width: number;
  text?: string;
}
export function clampOffset(offset: Point, scale: number, image: Size, viewport: Size): Point {
  const x = Math.max(0, (image.width * scale - viewport.width) / 2);
  const y = Math.max(0, (image.height * scale - viewport.height) / 2);
  return {
    x: x ? Math.min(x, Math.max(-x, offset.x)) : 0,
    y: y ? Math.min(y, Math.max(-y, offset.y)) : 0,
  };
}
export function zoomAtPoint(transform: Transform, scale: number, anchor: Point): Transform {
  const ratio = scale / transform.scale;
  return {
    scale,
    offset: {
      x: anchor.x - (anchor.x - transform.offset.x) * ratio,
      y: anchor.y - (anchor.y - transform.offset.y) * ratio,
    },
  };
}
export function updateHistory<T>(history: History<T>, present: T[]): History<T> {
  return { past: [...history.past, history.present], present, future: [] };
}
/**
 * 松手提交草稿时的历史决策；返回 null 表示不应产生新历史。
 * Bugfix: 矩形／椭圆／箭头只点击不拖动时包围盒为零、渲染不可见，过去仍无条件压栈，
 * 使 dirty 误为 true（关闭时弹未保存确认、可能导出无变化的图片）；
 * 选择模式拖动标注但指针实际未位移时，也不应留下一次"撤销后画面不变"的空历史。
 */
export function commitAnnotationDraft(
  present: readonly Annotation[],
  mark: Annotation,
  moving: boolean,
): Annotation[] | null {
  if (moving) {
    const current = present.find((item) => item.id === mark.id);
    if (
      !current ||
      current.points.length !== mark.points.length ||
      current.points.every((point, index) => {
        const moved = mark.points[index]!;
        return point.x === moved.x && point.y === moved.y;
      })
    )
      return null;
    return present.map((item) => (item.id === mark.id ? mark : item));
  }
  if (mark.tool !== "pen") {
    const start = mark.points[0];
    const end = mark.points.at(-1);
    if (start && end && start.x === end.x && start.y === end.y) return null;
  }
  return [...present, mark];
}
export function undoHistory<T>(history: History<T>): History<T> {
  const previous = history.past.at(-1);
  return previous
    ? {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future],
      }
    : history;
}
export function redoHistory<T>(history: History<T>): History<T> {
  const next = history.future[0];
  return next
    ? { past: [...history.past, history.present], present: next, future: history.future.slice(1) }
    : history;
}
