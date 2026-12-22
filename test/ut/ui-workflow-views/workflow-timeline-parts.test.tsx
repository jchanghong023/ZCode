// @vitest-environment jsdom
import { describe, expect, it, vi } from "bun:test";
import { MarchLight } from "../../../packages/ui/src/components/workflow-timeline/WorkflowMarchLight.js";
import {
  StreamChevrons,
  StreamChevronsBox,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowStreamChevrons.js";
import { StationMeta } from "../../../packages/ui/src/components/workflow-timeline/WorkflowStationMeta.js";
import {
  HoleFillMark,
  HoleWaitingMeta,
  HolesWaitingChip,
} from "../../../packages/ui/src/components/workflow-timeline/WorkflowHoleParts.js";
import { WorkflowTruncatedNotice } from "../../../packages/ui/src/components/workflow-timeline/WorkflowTruncatedNotice.js";
import { WorkflowMoreRow } from "../../../packages/ui/src/components/workflow-timeline/WorkflowMoreRow.js";
import type { TimelinePill } from "../../../packages/ui/src/components/workflow-timeline/timeline-model.js";
import { render } from "../support/render.js";
import { click, intl, makePill, makeRun, makeStation } from "./fixtures.js";

describe("MarchLight 行进边的光", () => {
  it("横向路径：渐变沿 x 从起点透明到终点示警色，路径描边指向该渐变", () => {
    const { container } = render(
      intl(
        <svg>
          <MarchLight d="M10 5 L110 5" from={{ x: 10, y: 5 }} to={{ x: 110, y: 5 }} id="ml-1" />,
        </svg>,
      ),
    );
    const gradient = container.querySelector("linearGradient")!;
    expect(gradient.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
    expect(gradient.getAttribute("x1")).toBe("10");
    expect(gradient.getAttribute("x2")).toBe("110");
    expect(gradient.getAttribute("y1")).toBe("0");
    const stops = [...gradient.querySelectorAll("stop")];
    expect(stops[0]?.getAttribute("offset")).toBe("0");
    expect(stops[0]?.getAttribute("stop-opacity")).toBe("0");
    expect(stops[1]?.getAttribute("offset")).toBe("0.8");
    const path = container.querySelector("[data-testid='workflow-march-light']")!;
    expect(path.getAttribute("d")).toBe("M10 5 L110 5");
    expect(path.getAttribute("stroke")).toContain("url(#ml-1)");
  });

  it("首尾同 x 的竖直路径改沿 y 铺渐变", () => {
    const { container } = render(
      intl(
        <svg>
          <MarchLight d="M10 5 V95" from={{ x: 10, y: 5 }} to={{ x: 10, y: 95 }} id="ml-2" />,
        </svg>,
      ),
    );
    const gradient = container.querySelector("linearGradient")!;
    expect(gradient.getAttribute("x1")).toBe("0");
    expect(gradient.getAttribute("x2")).toBe("0");
    expect(gradient.getAttribute("y1")).toBe("5");
    expect(gradient.getAttribute("y2")).toBe("95");
  });
});

describe("StreamChevrons 流轨箭头", () => {
  it("march 墨时三枚依次亮起（animationDelay 0/0.15s/0.3s）；faint 时静态", () => {
    const flowing = render(
      intl(
        <svg>
          <StreamChevrons ink="march" x={0} y={0} />
        </svg>,
      ),
    );
    const group = flowing.container.querySelector("[data-testid='workflow-stream-chevrons']")!;
    expect(group.getAttribute("data-stream-ink")).toBe("march");
    const paths = [...group.querySelectorAll("path")] as unknown as HTMLElement[];
    expect(paths).toHaveLength(3);
    expect(paths.map((p) => p.style.animationDelay)).toEqual(["0s", "0.15s", "0.3s"]);
    const faint = render(
      intl(
        <svg>
          <StreamChevrons ink="faint" x={0} y={0} count={2} />
        </svg>,
      ),
    );
    const faintPaths = [
      ...faint.container.querySelectorAll("[data-testid='workflow-stream-chevrons'] path"),
    ] as unknown as HTMLElement[];
    expect(faintPaths).toHaveLength(2);
    expect(faintPaths[0]?.style.animationDelay).toBe("");
  });

  it("StreamChevronsBox 是居中的小 SVG、竖直时宽高互换", () => {
    const horizontal = render(intl(<StreamChevronsBox ink="strong" />));
    const svgH = horizontal.container.querySelector("svg")!;
    expect(Number(svgH.getAttribute("width"))).toBeGreaterThan(Number(svgH.getAttribute("height")));
    const vertical = render(intl(<StreamChevronsBox ink="strong" direction="down" count={2} />));
    const svgV = vertical.container.querySelector("svg")!;
    expect(Number(svgV.getAttribute("height"))).toBeGreaterThan(Number(svgV.getAttribute("width")));
  });
});

describe("StationMeta 站头元数据", () => {
  it("两个信号都没有时整块缺席", () => {
    const { container } = render(intl(<StationMeta station={makeStation({})} />));
    expect(container.textContent).toBe("");
  });

  it("只有轮次：非 loop 站即使 rounds>0 也不显示；loop 且 rounds=0 也不显示", () => {
    const notLoop = render(
      intl(<StationMeta station={makeStation({ onLoop: false, rounds: 3 })} />),
    );
    expect(notLoop.container.querySelector("[data-testid='workflow-timeline-rounds']")).toBeNull();
    const zero = render(intl(<StationMeta station={makeStation({ onLoop: true, rounds: 0 })} />));
    expect(zero.container.querySelector("[data-testid='workflow-timeline-rounds']")).toBeNull();
  });

  it("loop 站显示轮次，title 是「已到访 n 次」；fraction 单独出现时只画分数", () => {
    const loop = render(
      intl(
        <StationMeta
          station={makeStation({ onLoop: true, rounds: 2, fraction: { settled: 1, observed: 4 } })}
        />,
      ),
    );
    const item = loop.container.querySelector("[data-testid='workflow-timeline-rounds']")!;
    expect(item.textContent).toContain("2");
    expect(item.getAttribute("title")).toBe("已到访 2 次");
    expect(
      loop.container.querySelector("[data-testid='workflow-timeline-fraction']")?.textContent,
    ).toBe("1/4");
    const fractionOnly = render(
      intl(<StationMeta station={makeStation({ fraction: { settled: 0, observed: 3 } })} />),
    );
    expect(
      fractionOnly.container.querySelector("[data-testid='workflow-timeline-rounds']"),
    ).toBeNull();
    expect(
      fractionOnly.container.querySelector("[data-testid='workflow-timeline-fraction']")
        ?.textContent,
    ).toBe("0/3");
  });
});

describe("留白部件", () => {
  it("HoleWaitingMeta 只对 waiting 亮「等待补全」，open/filled/缺席都不画", () => {
    expect(render(intl(<HoleWaitingMeta hole={undefined} />)).container.textContent).toBe("");
    for (const state of ["open", "filled"] as const) {
      const { container } = render(intl(<HoleWaitingMeta hole={{ siteId: "h", state }} />));
      expect(container.querySelector("[data-testid='workflow-hole-waiting']")).toBeNull();
    }
    const waiting = render(intl(<HoleWaitingMeta hole={{ siteId: "h", state: "waiting" }} />));
    expect(
      waiting.container.querySelector("[data-testid='workflow-hole-waiting']")?.textContent,
    ).toBe("等待补全");
  });

  it("HolesWaitingChip：0 不画、1 用单数、多个用复数；可点开 run、不可点时是静态 span", () => {
    expect(render(intl(<HolesWaitingChip count={0} />)).container.textContent).toBe("");
    const one = render(intl(<HolesWaitingChip count={1} />));
    expect(one.container.querySelector("[data-testid='workflow-digest-holes']")?.tagName).toBe(
      "SPAN",
    );
    expect(one.container.textContent).toContain("1 处留白待补全");
    const onOpen = vi.fn();
    const many = render(intl(<HolesWaitingChip count={3} onOpen={onOpen} />));
    const chip = many.container.querySelector("[data-testid='workflow-digest-holes']")!;
    expect(chip.tagName).toBe("BUTTON");
    expect(chip.textContent).toContain("3 处留白待补全");
    click(chip);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("HoleFillMark 带 data-fill-head（悬停点亮补全框的锚）与 testid", () => {
    const { container } = render(intl(<HoleFillMark holeId="hole#abc" />));
    const mark = container.querySelector("[data-testid='workflow-hole-fill-mark']")!;
    expect(mark.getAttribute("data-fill-head")).toBe("hole#abc");
  });
});

describe("WorkflowTruncatedNotice 截断提示", () => {
  it("不是 truncated 时不画", () => {
    const { container } = render(
      intl(<WorkflowTruncatedNotice run={makeRun({ truncated: false })} testId="tn" />),
    );
    expect(container.textContent).toBe("");
  });

  it("truncated 但 shown>=total 时不画（小表触界、步数一个不少）", () => {
    const { container } = render(
      intl(
        <WorkflowTruncatedNotice
          run={makeRun({ truncated: true, usage: { spentTokens: 1, nodesUsed: 2 } })}
          testId="tn"
        />,
      ),
    );
    expect(container.querySelector("[data-testid='tn']")).toBeNull();
  });

  it("真有步数被拒之表外时画「仅展示 shown/total 步」裸数字", () => {
    const { container } = render(
      intl(
        <WorkflowTruncatedNotice
          run={makeRun({
            truncated: true,
            usage: { spentTokens: 1, nodesUsed: 5, nodesUnlisted: 3 },
          })}
          testId="tn"
        />,
      ),
    );
    expect(container.querySelector("[data-testid='tn']")?.textContent).toContain(
      "仅展示 2/5 步的详情",
    );
  });

  it("run 缺席（已淘汰出投影）时不画", () => {
    const { container } = render(intl(<WorkflowTruncatedNotice run={undefined} testId="tn" />));
    expect(container.querySelector("[data-testid='tn']")).toBeNull();
  });
});

describe("WorkflowMoreRow 「还有 n 个」", () => {
  const deckPill = (name: string, over: Partial<TimelinePill> = {}) =>
    makePill({
      lane: { id: name, laneClass: "agent", name },
      laneClass: "agent",
      ...over,
    });

  it("有 failed 时红色 ✕n、并进可访问名；没有时没有失败段", () => {
    const withFailed = render(
      intl(
        <WorkflowMoreRow
          more={{ count: 5, deck: [deckPill("甲", { status: "failed" })], failed: 2 }}
          onOpen={() => {}}
        />,
      ),
    );
    expect(
      withFailed.container.querySelector("[data-testid='workflow-more-failed']")?.textContent,
    ).toContain("2");
    const row = withFailed.container.querySelector("[data-testid='workflow-roster-more-row']")!;
    expect(row.getAttribute("aria-label")).toContain("还有 5 个");
    expect(row.getAttribute("data-more-count")).toBe("5");
    const clean = render(
      intl(
        <WorkflowMoreRow
          more={{ count: 3, deck: [deckPill("乙")], failed: 0 }}
          onOpen={() => {}}
        />,
      ),
    );
    expect(clean.container.querySelector("[data-testid='workflow-more-failed']")).toBeNull();
  });

  it("deck 叠三张脸（按传入顺序）；给 onOpen 时整行是按钮且点击触发，没给时是 span", () => {
    const onOpen = vi.fn();
    const { container } = render(
      intl(
        <WorkflowMoreRow
          more={{
            count: 9,
            deck: [deckPill("一"), deckPill("二"), deckPill("三")],
            failed: 0,
          }}
          onOpen={onOpen}
        />,
      ),
    );
    const row = container.querySelector("[data-testid='workflow-roster-more-row']")!;
    expect(row.tagName).toBe("BUTTON");
    expect(container.querySelector("[data-testid='workflow-more-deck']")?.children.length).toBe(3);
    click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const staticRow = render(intl(<WorkflowMoreRow more={{ count: 2, deck: [], failed: 1 }} />));
    expect(
      staticRow.container.querySelector("[data-testid='workflow-roster-more-row']")?.tagName,
    ).toBe("SPAN");
    // 静态行上失败数写成读屏文本（span 上没有可访问名）
    expect(staticRow.container.querySelector(".sr-only")?.textContent).toContain("已失败");
  });

  it("enterDelayMs 透传到入场样式", () => {
    const { container } = render(
      intl(<WorkflowMoreRow enterDelayMs={150} more={{ count: 1, deck: [], failed: 0 }} />),
    );
    const row = container.querySelector("[data-testid='workflow-roster-more-row']") as HTMLElement;
    expect(row.style.animationDelay).toBe("150ms");
  });
});
