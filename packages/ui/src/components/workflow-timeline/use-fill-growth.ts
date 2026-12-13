import { useEffect, useState, type CSSProperties } from "react";
import { STATION_PITCH } from "./timeline-geometry.js";
import type { WorkflowTimelineModel } from "./timeline-model.js";

/**
 * 补全接进 run 时，
 * 插入列右侧的站按插入宽度滑开——一段 320ms 的 transform，播完即落在新位置（新位置就是布局位置，
 * 动画只从 −宽度 起步）。新站自己以 `wf-land` / `wf-rail-grow` 落地、区域两秒新鲜，都在别处。
 *
 * 模型没有时间也没有历史，所以「插入了几站」由组件对比前后两帧得出：新出现的补全头 + 站数增量。
 * 首帧没有前一帧，冷开一条已补全的时间线不滑。镜头不动：补全的第一站与留白同下标、同 x，
 * `scrollLeft` 不变就是「镜头停在等待站的 x 上」。reduced-motion 下 `.wf-slide` 的动画为 none，新行直接出现。
 */
export const SLIDE_MS = 320;

export interface FillSlide {
  /** 下标大于它的站滑动。 */
  after: number;
  /** 插入的宽度（px）：站从 −shift 滑到 0。 */
  shift: number;
  /** 每次生长换一个 key，让连着两次生长各播一遍。 */
  key: number;
}

interface SeenShape {
  key: string;
  stations: number;
  ids: readonly string[];
  fills: readonly string[];
}

function shapeOf(model: WorkflowTimelineModel): SeenShape {
  const fills = (model.fills ?? []).map((fill) => fill.holeId);
  const ids = model.stations.map((station) => station.id);
  return {
    key: `${ids.join("\u0000")}\u0001${fills.join("\u0000")}`,
    stations: ids.length,
    ids,
    fills,
  };
}

/** 前一帧到这一帧长出了什么：新的补全头且站数增加才算生长。 */
export function fillGrowth(
  previous: Pick<SeenShape, "stations" | "ids" | "fills">,
  model: WorkflowTimelineModel,
): Pick<FillSlide, "after" | "shift"> | undefined {
  const grown = (model.fills ?? []).filter((fill) => !previous.fills.includes(fill.holeId));
  if (grown.length === 0) return undefined;
  const after = Math.max(...grown.map((fill) => fill.to));
  // 末尾同 delta 新开的阶段也在站数增量里，但它不在插入列左侧：把它算进滑动宽度会让右侧旧站
  // 的动画出发点左移一站宽。只把 `after` 之前的新增（净增量减去区间外的新站）当作插入宽度。
  const before = new Set(previous.ids);
  let appended = 0;
  for (let index = after + 1; index < model.stations.length; index += 1) {
    if (!before.has(model.stations[index]!.id)) appended += 1;
  }
  const shift = (model.stations.length - previous.stations - appended) * STATION_PITCH;
  if (shift <= 0) return undefined;
  return { after, shift };
}

export function useFillGrowth(model: WorkflowTimelineModel): FillSlide | undefined {
  const shape = shapeOf(model);
  const [seen, setSeen] = useState(shape);
  const [slide, setSlide] = useState<FillSlide | undefined>(undefined);
  // 渲染期派生（React 的「从 props 派生状态」写法）：与上一帧形状不同时就地记下这一帧，有生长就起一班滑动。
  if (seen.key !== shape.key) {
    const growth = fillGrowth(seen, model);
    setSeen(shape);
    if (growth !== undefined) setSlide((current) => ({ ...growth, key: (current?.key ?? 0) + 1 }));
  }
  // 动画播完（或 reduced-motion 下根本没播）就摘掉类，免得之后重挂的站再播一遍。
  useEffect(() => {
    if (slide === undefined) return undefined;
    const timer = setTimeout(() => setSlide(undefined), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [slide]);
  return slide;
}

export function slideClass(index: number, slide: FillSlide | undefined): string | undefined {
  return slide !== undefined && index > slide.after ? "wf-slide" : undefined;
}

export function slideStyle(index: number, slide: FillSlide | undefined): CSSProperties {
  return slide !== undefined && index > slide.after
    ? ({ "--wf-slide": `${-slide.shift}px` } as CSSProperties)
    : {};
}
