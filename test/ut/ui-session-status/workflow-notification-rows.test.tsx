// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  WorkflowNotificationMeta,
  WorkflowRunHole,
} from "../../../packages/shared/src/zcode-protocol-v4/index.js";
import { WorkflowNotificationArtifactChips } from "../../../packages/ui/src/v4/WorkflowNotificationArtifactChips.js";
import { WorkflowNotificationHoleRow } from "../../../packages/ui/src/v4/WorkflowNotificationHoleRow.js";
import {
  WorkflowNotificationToolRow,
  workflowRowNotification,
  type WorkflowRowNotification,
} from "../../../packages/ui/src/v4/WorkflowNotificationToolRow.js";
import { render } from "../support/render.js";
import { click, LIGHT_THEME, wrap } from "./helpers.js";

// CodeBlock 的高亮渲染（@pierre/diffs）直接 new ResizeObserver，jsdom 未提供。
if (typeof globalThis.ResizeObserver === "undefined") {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

/** 代码块高亮走 shadow DOM：普通 textContent 看不到正文，递归把影子树文本拼出来。 */
function deepText(root: ParentNode): string {
  let text = "";
  for (const el of root.querySelectorAll("*")) {
    text += el.textContent ?? "";
    const shadow = (el as HTMLElement).shadowRoot;
    if (shadow) text += deepText(shadow);
  }
  return text;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

let keySeq = 0;
function nextKey() {
  keySeq += 1;
  return `k${keySeq}`;
}

type Terminal = Extract<WorkflowNotificationMeta, { kind: "terminal" }>;
type Escalation = Extract<WorkflowNotificationMeta, { kind: "escalation" }>;
type HoleNotification = Extract<WorkflowNotificationMeta, { kind: "hole" }>;

const terminalOf = (over: Partial<Terminal> = {}): Terminal => ({
  kind: "terminal",
  status: "completed",
  summary: "完成摘要",
  ...over,
});

const escalationOf = (over: Partial<Escalation> = {}): Escalation => ({
  kind: "escalation",
  qid: "q1",
  actor: "lane-1",
  question: "请选择发布渠道",
  ...over,
});

function drawRow(
  notification: WorkflowRowNotification,
  props: Partial<Parameters<typeof WorkflowNotificationToolRow>[0]> = {},
) {
  return render(
    wrap(
      <WorkflowNotificationToolRow
        notification={notification}
        runName="周报工作流"
        testIdKey={nextKey()}
        theme={LIGHT_THEME}
        forceOpen
        {...props}
      />,
    ),
  );
}

describe("workflowRowNotification 宿主联接", () => {
  it("非 workflow 来源或缺载荷时没有通知行", () => {
    expect(workflowRowNotification(undefined)).toBeUndefined();
    expect(
      workflowRowNotification({ backgroundSource: "bash", workId: "w1", title: "t" }),
    ).toBeUndefined();
    expect(
      workflowRowNotification({ backgroundSource: "workflow", workId: "w1", title: "t" }),
    ).toBeUndefined();
  });

  it("workflowNotification 在场时原样用它；只有 blocked 时拼成 blocked 行", () => {
    const notification = terminalOf();
    expect(
      workflowRowNotification({
        backgroundSource: "workflow",
        workId: "run-1",
        title: "t",
        workflowNotification: notification,
        workflowBlocked: { questions: 1, holes: 0, sinceMs: 1000 },
      }),
    ).toBe(notification);
    expect(
      workflowRowNotification({
        backgroundSource: "workflow",
        workId: "run-1",
        title: "t",
        workflowBlocked: { questions: 2, holes: 1, sinceMs: 300_000 },
      }),
    ).toEqual({ kind: "blocked", questions: 2, holes: 1, sinceMs: 300_000 });
  });
});

describe("WorkflowNotificationToolRow 终态行", () => {
  it("completed 的 prose 结果在展开体、头部是种类词与 run 名", () => {
    const { container } = drawRow(terminalOf({ result: "交付了季度报告全文。" }));
    expect(container.textContent).toContain("工作流已完成");
    expect(container.textContent).toContain("周报工作流");
    expect(
      container.querySelector("[data-testid$='workflow-notification-result']")?.textContent,
    ).toContain("交付了季度报告全文。");
  });

  it("json 结果被美化后进代码块；坏 JSON 保留原文不丢弃", async () => {
    const good = drawRow(terminalOf({ result: '{"b":1,"a":[1,2]}', resultForm: "json" }));
    // CodeBlock 高亮是异步的（shiki 按需加载），等它落定再断言成文。
    for (let i = 0; i < 40; i += 1) {
      await act(async () => {
        await delay(50);
      });
      if (deepText(good.container).includes('"b": 1')) break;
    }
    const code = deepText(
      good.container.querySelector("[data-testid$='workflow-notification-result']")!,
    );
    expect(code).toContain('"b": 1');
    expect(code).toContain('"a": [');

    const bad = drawRow(terminalOf({ result: '{"b":1,', resultForm: "json" }));
    for (let i = 0; i < 40; i += 1) {
      await act(async () => {
        await delay(50);
      });
      if (deepText(bad.container).includes('{"b":1,')) break;
    }
    expect(deepText(bad.container)).toContain('{"b":1,');
  });

  it("errored 只画错误面板；头部仍是工作流出错而不是工具失败装置", () => {
    const { container } = drawRow(
      terminalOf({ status: "errored", error: "引擎在节点 3 崩溃", result: "不该出现的结果" }),
    );
    expect(container.textContent).toContain("工作流出错");
    expect(container.textContent).toContain("引擎在节点 3 崩溃");
    expect(container.textContent).not.toContain("不该出现的结果");
  });

  it("stopped 的原因词跟在种类词后；没有 result/error 时整行不可展开", () => {
    const stopped = drawRow(terminalOf({ status: "stopped", stopReason: "user" }));
    expect(stopped.container.textContent).toContain("工作流已停止 · 你停止的");

    const bare = drawRow(terminalOf({ status: "completed" }));
    expect(
      bare.container.querySelector("[data-testid$='workflow-notification-result']"),
    ).toBeNull();
    expect(bare.container.textContent).toContain("工作流已完成");
  });

  it("展开体里的查看实例详情回宿主；没有回调时没有这个链接", () => {
    const onOpenRun = vi.fn();
    const { container } = drawRow(terminalOf({ result: "结果" }), { onOpenRun });
    const link = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("查看实例详情"),
    )!;
    click(link);
    expect(onOpenRun).toHaveBeenCalledTimes(1);

    const noLink = drawRow(terminalOf({ result: "结果" }));
    expect(
      [...noLink.container.querySelectorAll("button")].some((b) =>
        b.textContent?.includes("查看实例详情"),
      ),
    ).toBe(false);
  });

  it("折叠头部的产物药丸可点开对应产物且不展开行；没有打开回调时药丸禁用", () => {
    const onOpenArtifact = vi.fn();
    const { container } = render(
      wrap(
        <WorkflowNotificationToolRow
          notification={terminalOf({
            result: "结果正文",
            artifacts: [
              { id: "art-1", kind: "file", title: "报告.pdf", version: 2 },
              { id: "art-2", kind: "markdown", title: "纪要", version: 1 },
            ],
            artifactsTruncated: true,
          })}
          runName="周报工作流"
          testIdKey={nextKey()}
          theme={LIGHT_THEME}
          onOpenArtifact={onOpenArtifact}
        />,
      ),
    );
    const chips = container.querySelector("[data-testid='workflow-notification-artifacts']")!;
    expect(chips.textContent).toContain("+…");
    const pill = [...chips.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("报告"),
    )!;
    click(pill);
    expect(onOpenArtifact).toHaveBeenCalledWith("art-1");
    // 点药丸没有顺带展开正文（事件在条这一层止步）。
    expect(container.textContent).not.toContain("结果正文");

    const disabled = drawRow(
      terminalOf({
        result: "结果",
        artifacts: [{ id: "art-9", kind: "file", title: "附件", version: 1 }],
      }),
      { forceOpen: false },
    );
    const disabledPill = disabled.container.querySelector<HTMLButtonElement>(
      "[data-testid='workflow-notification-artifacts'] button",
    )!;
    expect(disabledPill.disabled).toBe(true);
  });
});

describe("WorkflowNotificationToolRow 升级行三态", () => {
  it("没有活投影时是「提出了问题」，展开体有问题全文与背景、没有等待时长", () => {
    const { container } = drawRow(
      escalationOf({ question: "用哪个渠道发布？", context: "客户在等答复" }),
    );
    expect(container.textContent).toContain("子代理提出了问题");
    expect(container.textContent).toContain("用哪个渠道发布？");
    expect(container.textContent).toContain("背景");
    expect(container.textContent).toContain("客户在等答复");
  });

  it("qid 在待答集合里时是等待回答：种类词翻转并报已等多久", () => {
    const { container } = drawRow(escalationOf({ askedAt: Date.now() - 120_000 }), {
      pendingQids: new Set(["q1"]),
    });
    expect(container.textContent).toContain("子代理正在等待回答");
    expect(container.textContent).toContain("2 分钟前");
    expect(container.textContent).not.toContain("背景");
  });

  it("无需投影更新也会刷新等待用时；问题答完后原地撤下计时", () => {
    vi.useFakeTimers();
    try {
      const notification = escalationOf({ askedAt: Date.now() - 40_000 });
      const key = nextKey();
      const node = (pendingQids: ReadonlySet<string>) =>
        wrap(
          <WorkflowNotificationToolRow
            notification={notification}
            runName="周报工作流"
            testIdKey={key}
            theme={LIGHT_THEME}
            pendingQids={pendingQids}
            forceOpen
          />,
        );
      const view = render(node(new Set(["q1"])));
      expect(view.container.textContent).toContain("刚刚");
      act(() => vi.advanceTimersByTime(30_000));
      expect(view.container.textContent).toContain("1 分钟前");
      view.rerender(node(new Set<string>()));
      expect(view.container.textContent).toContain("子代理的问题已回答");
      expect(view.container.textContent).not.toContain("1 分钟前");
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("折叠头部只画压成一行的长问题预览并截断", () => {
    const long = `第一行\n  第二行 ${"字".repeat(200)}`;
    const { container } = render(
      wrap(
        <WorkflowNotificationToolRow
          notification={escalationOf({ question: long })}
          runName="周报工作流"
          testIdKey={nextKey()}
          theme={LIGHT_THEME}
        />,
      ),
    );
    const rowText = container.textContent ?? "";
    expect(rowText).toContain("第一行 第二行");
    expect(rowText).toContain("…");
    expect(rowText).not.toContain("第一行\n");
  });
});

describe("WorkflowNotificationToolRow 停驻与阻塞行", () => {
  it("stall 报已无成功请求的分钟数，并列出原因与并发上限（有的才列）", () => {
    const { container } = drawRow({
      kind: "stall",
      sinceMs: 20 * 60_000,
      reason: "模型服务限流",
      cap: 6,
    });
    expect(container.textContent).toContain("工作流等待模型");
    expect(container.textContent).toContain("20 分钟没有一次成功的模型请求");
    expect(container.textContent).toContain("重试原因");
    expect(container.textContent).toContain("模型服务限流");
    expect(container.textContent).toContain("最大并发数");
    expect(container.textContent).toContain("6");

    const bare = drawRow({ kind: "stall", sinceMs: 1000 });
    expect(bare.container.textContent).toContain("已有 1 分钟没有一次成功的模型请求");
    expect(bare.container.textContent).not.toContain("重试原因");
  });

  it("blocked 把未决的问题/留白计数与等待时长拼成一行，零计数不出现", () => {
    const { container } = drawRow({
      kind: "blocked",
      questions: 2,
      holes: 1,
      sinceMs: 5 * 60_000,
    });
    expect(container.textContent).toContain("工作流等待主代理");
    expect(container.textContent).toContain("2 个待答问题 · 1 处留白 · 已等待 5 分钟");

    const onlyTime = drawRow({ kind: "blocked", questions: 0, holes: 0, sinceMs: 60_000 });
    const body = onlyTime.container.querySelector("[data-testid='workflow-notification-blocked']")!;
    expect(body.textContent).toContain("已等待 1 分钟");
    expect(body.textContent).not.toContain("待答问题");
    expect(body.textContent).not.toContain("留白");
  });
});

describe("WorkflowNotificationToolRow 留白行委托", () => {
  const hole: HoleNotification = {
    kind: "hole",
    siteId: "hole-1",
    ordinal: 0,
    name: "受众",
    type: "string",
    prompt: "写给谁看？",
  };

  it("hole 通知走留白行：状态由 run 投影的 holes 活翻转", () => {
    const waiting: WorkflowRunHole[] = [
      { siteId: "hole-1", ordinal: 0, name: "受众", state: "waiting" },
    ];
    const { container } = drawRow(hole, { holes: waiting });
    expect(container.querySelector("[data-hole-state='waiting']")).not.toBeNull();
    expect(container.textContent).toContain("受众");
    expect(container.textContent).toContain("写给谁看？");
  });
});

describe("WorkflowNotificationHoleRow", () => {
  const base: HoleNotification = {
    kind: "hole",
    siteId: "hole-1",
    ordinal: 0,
    name: "目标受众",
    type: "string",
  };

  function drawHole(
    notification: HoleNotification,
    props: Partial<Parameters<typeof WorkflowNotificationHoleRow>[0]> = {},
  ) {
    return render(
      wrap(
        <WorkflowNotificationHoleRow
          notification={notification}
          runName="周报工作流"
          toolId={nextKey()}
          holes={undefined}
          forceOpen
          {...props}
        />,
      ),
    );
  }

  const holeOf = (state: WorkflowRunHole["state"]): WorkflowRunHole[] => [
    { siteId: "hole-1", ordinal: 0, name: "目标受众", state },
  ];

  it("run 不在投影里时是中性「工作流留白」，不谎报等待或完成", () => {
    const { container } = drawHole(base, { holes: undefined });
    expect(container.querySelector("[data-hole-state='left']")).not.toBeNull();
    expect(container.textContent).toContain("工作流留白");
    expect(container.textContent).not.toContain("等待中");
    // 投影里没有这个 siteId 也退回中性词。
    const other = drawHole(base, {
      holes: [{ siteId: "别的留白", ordinal: 0, name: "别的", state: "filled" }],
    });
    expect(other.container.querySelector("[data-hole-state='left']")).not.toBeNull();
  });

  it("waiting 时报等待补全与等待时长，filled 时报已补全", () => {
    const waiting = drawHole(
      { ...base, reachedAt: Date.now() - 3 * 60_000 },
      { holes: holeOf("waiting") },
    );
    expect(waiting.container.querySelector("[data-hole-state='waiting']")).not.toBeNull();
    expect(waiting.container.textContent).toContain("等待补全");
    expect(
      waiting.container.querySelector("[data-testid='workflow-hole-notification-waited']")
        ?.textContent,
    ).toContain("3 分钟前");

    const filled = drawHole(base, { holes: holeOf("filled") });
    expect(filled.container.querySelector("[data-hole-state='filled']")).not.toBeNull();
    expect(filled.container.textContent).toContain("留白已补全");
    expect(
      filled.container.querySelector("[data-testid='workflow-hole-notification-waited']"),
    ).toBeNull();
  });

  it("展开体：提示全文、站在哪两站之间、草稿路径带行号；点开 run 回宿主", () => {
    const onOpenRun = vi.fn();
    const { container } = drawHole(
      {
        ...base,
        prompt: "请补全受众定位",
        before: "调研",
        after: "撰写",
        draftPath: "drafts/wf.ts",
        line: 42,
      },
      { onOpenRun },
    );
    const body = container.querySelector("[data-testid='workflow-hole-notification-body']")!;
    expect(body.textContent).toContain("请补全受众定位");
    expect(body.textContent).toContain("留白位于「调研」之后、「撰写」之前");
    expect(
      container.querySelector("[data-testid='workflow-hole-notification-draft']")?.textContent,
    ).toBe("drafts/wf.ts:L42");
    const link = [...body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("查看实例详情"),
    )!;
    click(link);
    expect(onOpenRun).toHaveBeenCalledTimes(1);
  });

  it("只站在一侧时说一侧；两侧都缺席时不编造位置；草稿没有行号时只给路径", () => {
    const afterOnly = drawHole({ ...base, before: "调研" });
    expect(afterOnly.container.textContent).toContain("留白位于「调研」之后");
    const beforeOnly = drawHole({ ...base, after: "撰写", draftPath: "d.ts" });
    expect(beforeOnly.container.textContent).toContain("留白位于「撰写」之前");
    expect(
      beforeOnly.container.querySelector("[data-testid='workflow-hole-notification-draft']")
        ?.textContent,
    ).toBe("d.ts");

    const bare = drawHole(base);
    const body = bare.container.querySelector("[data-testid='workflow-hole-notification-body']")!;
    expect(body.textContent).not.toContain("留白位于");
    expect(body.textContent).not.toContain("草稿");
  });

  it("折叠头部的类型不出现（type 是作者原文，不上界面）", () => {
    const { container } = drawHole(base);
    expect(
      container.querySelector("[data-testid='workflow-hole-notification-name']")?.textContent,
    ).toBe("目标受众");
    expect(container.textContent).not.toContain("string");
  });
});

describe("WorkflowNotificationArtifactChips", () => {
  const artifacts = [
    { id: "a1", kind: "file" as const, title: "报告", version: 1 },
    { id: "a2", kind: "markdown" as const, title: "纪要", version: 1 },
    { id: "a3", kind: "table" as const, title: "数据表", version: 1 },
    { id: "a4", kind: "chart" as const, title: "图表", version: 1 },
    { id: "a5", kind: "board" as const, title: "看板", version: 1 },
  ];

  it("至多三枚药丸，其余折成 +N；点药丸只开产物、不冒泡给外层", () => {
    const onOpenArtifact = vi.fn();
    const onOuterClick = vi.fn();
    const { container } = render(
      wrap(
        <div onClick={onOuterClick}>
          <WorkflowNotificationArtifactChips
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
          />
        </div>,
      ),
    );
    const pills = container.querySelectorAll(
      "[data-testid='workflow-notification-artifacts'] button",
    );
    expect(pills).toHaveLength(3);
    expect(
      container.querySelector("[data-testid='workflow-notification-artifacts-more']")?.textContent,
    ).toContain("+2");
    click(pills[1]!);
    expect(onOpenArtifact).toHaveBeenCalledWith("a2");
    expect(onOuterClick).not.toHaveBeenCalled();
  });

  it("被砍过时溢出写 … 不报假数字；没有回调时药丸禁用但仍在", () => {
    const { container } = render(
      wrap(<WorkflowNotificationArtifactChips artifacts={artifacts} truncated />),
    );
    expect(
      container.querySelector("[data-testid='workflow-notification-artifacts-more']")?.textContent,
    ).toContain("+…");
    const pill = container.querySelector<HTMLButtonElement>(
      "[data-testid='workflow-notification-artifacts'] button",
    )!;
    expect(pill.disabled).toBe(true);
    expect(pill.textContent).toContain("报告");
  });

  it("点空白溢出格会计入外层可点区域（冒泡到宿主的折叠开关）", () => {
    const onOuterClick = vi.fn();
    const { container } = render(
      wrap(
        <div onClick={onOuterClick}>
          <WorkflowNotificationArtifactChips artifacts={artifacts} onOpenArtifact={vi.fn()} />
        </div>,
      ),
    );
    click(container.querySelector("[data-testid='workflow-notification-artifacts-more']"));
    expect(onOuterClick).toHaveBeenCalledTimes(1);
  });
});
