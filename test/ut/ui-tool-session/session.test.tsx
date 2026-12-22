// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "bun:test";
import {
  SessionToolCallBlock,
  ToolDetailSection,
} from "../../../packages/ui/src/ToolCallBlocks/session/contract.js";
import type { ToolCallBlockRenderContext } from "../../../packages/ui/src/ToolCallBlocks/shared.js";
import type { TaskChatToolCall } from "../../../packages/ui/src/lib/taskChatMessageTypes.js";
import { render } from "../support/render.js";
import {
  buttonByLabel,
  click,
  directContext,
  expand,
  makePlatform,
  makeToolCall,
  textOf,
  toggleButton,
  wrap,
} from "../ui-tool-views/fixtures.js";

function showSession(
  patch: Partial<TaskChatToolCall>,
  context: Partial<ToolCallBlockRenderContext> = {},
  platform = makePlatform(),
) {
  const toolCall = makeToolCall(patch);
  return {
    ...render(
      wrap(
        <SessionToolCallBlock {...directContext(toolCall, { forceOpen: true, ...context })} />,
        platform.service,
      ),
    ),
    platform,
    toolCall,
  };
}

function section(container: HTMLElement, label: string): HTMLElement {
  const match = [...container.querySelectorAll("section")].find(
    (item) => item.querySelector("h4")?.textContent === label,
  );
  if (!match) throw new Error(`Missing section ${label}`);
  return match;
}

function listRows(container: HTMLElement): string[] {
  return [...container.querySelectorAll("li")].map(textOf);
}

const longId = "123456789012345678901234567890";
const abbreviated = "123456789012…567890";

describe("会话查找", () => {
  it("在展开前给出总数；展开后可区分标题、缩写和未知会话，并只复制可见结果", async () => {
    const { container, platform } = showSession(
      {
        kind: "legacy",
        toolName: "ListSessions",
        input: { title: "查询关键词" },
        output: JSON.stringify({
          sessions: [
            { title: "发布清单", session: { sessionId: "release" }, status: "idle" },
            { title: "  ", session: { sessionId: longId }, status: "needs_attention" },
            null,
          ],
          searchScope: { scopes: ["personal"], unavailableSources: [{ name: "other" }] },
          nextCursor: "opaque cursor",
        }),
      },
      { forceOpen: false },
    );
    expect(textOf(toggleButton(container))).toContain("查找会话");
    expect(textOf(toggleButton(container))).toContain("找到 3 个会话");
    expect(textOf(container)).not.toContain("发布清单");

    await expand(container);
    expect(listRows(container)).toEqual([
      "发布清单空闲",
      `${abbreviated}需要处理`,
      "未知会话结果未知",
    ]);
    expect(container.querySelector(`[title="${longId}"]`)?.textContent).toBe(abbreviated);
    expect(textOf(section(container, "搜索范围"))).toContain("部分来源未搜索");
    expect(textOf(container)).toContain("还有更多结果");
    expect(textOf(container)).not.toContain("opaque cursor");
    await click(buttonByLabel(container, "复制 会话"));
    expect(platform.clipboard).toEqual([
      `发布清单 — 空闲\n${abbreviated} — 需要处理\n未知会话 — 结果未知`,
    ]);
  });

  it.each([
    { scopes: ["personal"], incomplete: false },
    { scopes: [], incomplete: true },
  ])("零条结果仍区分是否真的搜索过来源 ($incomplete)", ({ scopes, incomplete }) => {
    const { container } = showSession({
      kind: "ListSessions",
      output: { sessions: [], searchScope: { scopes }, nextCursor: "   " },
    });
    expect(textOf(container)).toContain("找到 0 个会话");
    expect(textOf(section(container, "会话"))).toContain("已搜索范围内未找到会话");
    expect(textOf(container).includes("部分来源未搜索")).toBe(incomplete);
    expect(container.querySelector("button[aria-label='复制 会话']")).toBeNull();
    expect(textOf(container)).not.toContain("还有更多结果");
  });

  it("尚未完成的查找保留检索词，而不是误报零条结果", () => {
    const { container } = showSession({
      kind: "ListSessions",
      status: "in_progress",
      input: '{"title":"本周发布"}',
    });
    expect(textOf(container)).toContain("本周发布");
    expect(textOf(container)).toContain("查找中");
    expect(textOf(section(container, "结果"))).toContain("等待结果");
    expect(textOf(container)).not.toContain("找到 0 个会话");
  });

  it("出错时仅呈现当次错误，不把残留数据当成会话清单或下一页", async () => {
    const { container, platform } = showSession(
      {
        kind: "ListSessions",
        status: "in_progress",
        input: { title: "本周发布" },
        output: { sessions: [{ title: "残留会话" }], nextCursor: "old-page" },
      },
      { errorText: "会话索引不可用\n请稍后重试" },
    );
    expect(textOf(container)).toContain("本周发布");
    expect(textOf(container)).toContain("执行失败");
    expect(textOf(section(container, "结果"))).toContain("会话索引不可用\n请稍后重试");
    expect(textOf(container)).not.toMatch(/查找中|残留会话|还有更多结果/);
    await click(buttonByLabel(container, "复制 结果"));
    expect(platform.clipboard).toEqual(["会话索引不可用\n请稍后重试"]);
  });
});

describe("会话读取", () => {
  it("仅缺少当次输出时读取旧快照中的摘要，保留可查看的完整会话标识", () => {
    const { container } = showSession({
      kind: "ReadSession",
      input: { sessionId: "request-id" },
      raw: JSON.stringify({
        rawOutput: JSON.stringify({
          view: "summary",
          summary: { title: "迁移检查", session: { sessionId: longId }, status: "interrupted" },
        }),
      }),
    });
    const target = section(container, "目标会话");
    expect(target.querySelector(`[title="${longId}"]`)?.textContent).toBe("迁移检查");
    expect(textOf(section(container, "结果"))).toContain("已停止");
    expect(textOf(container)).not.toContain("request-id");
  });

  it.each([{ output: null }, { output: "  " }, { output: 17 }, { output: [] }])(
    "当前结果 $output 无可显示内容时，仍不回退到陈旧成功",
    ({ output }) => {
      const { container } = showSession({
        kind: "ReadSession",
        input: { session: { sessionId: "original-target" } },
        output,
        raw: { rawOutput: { view: "summary", summary: { title: "旧会话", status: "completed" } } },
      });
      expect(textOf(section(container, "目标会话"))).toContain("original-target");
      expect(textOf(section(container, "结果"))).toContain("暂无可展示结果");
      expect(textOf(container)).not.toMatch(/旧会话|已完成/);
    },
  );

  it.each(["  {截断片段\n后续内容已保存", '"读取结果已保存"'])(
    "文本预览 %s 按原有行保留并复制，而不误报没结果",
    async (output) => {
      const { container, platform } = showSession({ kind: "ReadSession", output });
      const expected = output.startsWith('"') ? "读取结果已保存" : output;
      expect(textOf(container)).toContain("文本结果");
      expect(section(container, "结果").querySelector("p")?.textContent).toBe(expected);
      await click(buttonByLabel(container, "复制 结果"));
      expect(platform.clipboard).toEqual([expected]);
    },
  );

  it("消息页按服务端顺序显示可读角色和分行正文，过滤非文本记录", async () => {
    const { container, platform } = showSession({
      kind: "ReadSession",
      input: { sessionId: "old-target" },
      output: {
        view: "messages",
        session: { sessionId: longId },
        messages: [
          { role: "user", text: "第一行\n第二行" },
          { role: "assistant", text: "答复" },
          { role: "system", text: "系统通知" },
          { role: "tool", text: "工具回执" },
          { role: "visitor", text: "外部消息" },
          { role: "user", text: { secret: "无效负载" } },
        ],
        nextCursor: "page-two",
      },
    });
    expect(section(container, "目标会话").querySelector(`[title="${longId}"]`)?.textContent).toBe(
      abbreviated,
    );
    const messages = section(container, "消息记录");
    expect([...messages.querySelectorAll("p")].map(textOf)).toEqual([
      "用户",
      "第一行\n第二行",
      "助手",
      "答复",
      "系统",
      "系统通知",
      "工具",
      "工具回执",
      "消息",
      "外部消息",
    ]);
    expect(textOf(container)).toContain("还有更多结果");
    await click(buttonByLabel(messages, "复制 消息记录"));
    expect(platform.clipboard).toEqual([
      "用户\n第一行\n第二行\n\n助手\n答复\n\n系统\n系统通知\n\n工具\n工具回执\n\n消息\n外部消息",
    ]);
  });

  it("消息页没有有效正文时提供空页提示，而不是无用的复制入口", () => {
    const { container } = showSession({
      kind: "ReadSession",
      output: { view: "messages", messages: [false, { role: "user" }] },
    });
    const messages = section(container, "消息记录");
    expect(textOf(messages)).toContain("暂无消息");
    expect(messages.querySelector("button")).toBeNull();
  });

  it("截断的会话结果通过显式加载入口请求对应工具，而不是在卡片打开时自动查询", async () => {
    const onLoadFullToolCallFields = vi
      .fn<(toolId: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    const { container, toolCall } = showSession(
      {
        kind: "ReadSession",
        output: "预算内预览",
        snapshotRefs: [
          { field: "output", refId: "r1", hash: "h1", fullBytes: 4096, previewBytes: 128 },
        ],
      },
      { onLoadFullToolCallFields },
    );
    expect(textOf(section(container, "结果"))).toContain("预算内预览");
    const load = buttonByLabel(container, "加载完整工具数据");
    expect(onLoadFullToolCallFields).not.toHaveBeenCalled();
    await click(load);
    expect(onLoadFullToolCallFields.mock.calls).toEqual([[toolCall.toolId]]);
  });
});

describe("向会话发送消息", () => {
  it.each([
    { admission: "accepted", delivery: "queued", reason: "目标正在工作", expected: "已排队" },
    { admission: "accepted", delivery: "forwarded", reason: undefined, expected: "已接收" },
    { admission: "rejected", delivery: "queued", reason: "列表不可见", expected: "已拒绝" },
    { admission: undefined, delivery: "queued", reason: "回执不完整", expected: "结果未知" },
  ])(
    "工具完成后展示实际投递回执 $expected，不把运行完成当成消息已处理",
    async ({ admission, delivery, reason, expected }) => {
      const { container, platform } = showSession({
        kind: "SendToSession",
        input: { sessionId: "session-A", prompt: "核对发布\n通知值班同事" },
        output: { admission, delivery, reason },
      });
      expect(textOf(container)).toContain("session-A");
      const receipt = [expected, reason].filter(Boolean).join("\n");
      expect(section(container, "结果").querySelector("p")?.textContent).toBe(receipt);
      expect(textOf(container)).not.toContain("已完成");
      await click(buttonByLabel(container, "复制 消息"));
      await click(buttonByLabel(container, "复制 结果"));
      expect(platform.clipboard).toEqual(["核对发布\n通知值班同事", receipt]);
    },
  );

  it.each([
    { callStatus: "pending", expected: "等待中" },
    { callStatus: "in_progress", expected: "发送中" },
  ])("$callStatus 时可检查原消息，但不会展示尚未产生的投递回执", ({ callStatus, expected }) => {
    const { container } = showSession({
      kind: "SendToSession",
      status: callStatus,
      input: { prompt: "待发送内容" },
    });
    expect(textOf(container)).toContain(expected);
    expect(textOf(section(container, "消息"))).toContain("待发送内容");
    expect(textOf(section(container, "结果"))).toContain("等待结果");
    expect(textOf(container)).not.toMatch(/结果未知|已接收/);
  });

  it.each([
    { callStatus: "denied", expected: "已拒绝" },
    { callStatus: "stopped", expected: "已停止" },
    { callStatus: "failed", expected: "执行失败" },
  ])("$callStatus 覆盖残留的业务成功回执", ({ callStatus, expected }) => {
    const { container } = showSession({
      kind: "SendToSession",
      status: callStatus,
      output: { admission: "accepted", delivery: "queued", reason: "过时回执" },
    });
    expect(textOf(section(container, "结果"))).toContain(expected);
    expect(textOf(container)).not.toMatch(/已排队|过时回执|等待结果/);
  });
});

describe("等待会话", () => {
  it("以返回的等待记录为准计数去重，逐条保留处理提醒和原因", async () => {
    const { container, platform } = showSession({
      kind: "WaitSessions",
      input: { operations: [{ sessionId: "request-only" }] },
      output: {
        status: "completed",
        operations: [
          {
            operation: { session: { sessionId: longId } },
            status: "needs_attention",
            attention: { message: "请确认发布" },
            reason: "等待审核",
          },
          { operation: { session: { sessionId: longId } }, status: "completed" },
          { operation: { session: { sessionId: "phase-b" } }, status: "unexpected" },
          { status: "failed" },
        ],
      },
    });
    expect(textOf(container)).toContain("2 个会话");
    expect(textOf(container)).not.toContain("request-only");
    expect(listRows(container)).toEqual([
      `${abbreviated}需要处理等待审核请确认发布`,
      `${abbreviated}已完成`,
      "phase-b结果未知",
      "未知会话执行失败",
    ]);
    expect(textOf(section(container, "结果"))).toContain("等待结束");
    await click(buttonByLabel(container, "复制 会话"));
    expect(platform.clipboard).toEqual([
      `${abbreviated}\n需要处理\n等待审核\n请确认发布\n\n${abbreviated}\n已完成\n\nphase-b\n结果未知\n\n未知会话\n执行失败`,
    ]);
  });

  it("尚无等待回执时显示正在等待的目标；没有标识的行不计入会话数", () => {
    const { container } = showSession({
      kind: "WaitSessions",
      status: "in_progress",
      input: { operations: [{ session: { sessionId: "linked" } }, { sessionId: "flat" }, {}] },
    });
    expect(textOf(container)).toContain("2 个会话");
    expect(listRows(container)).toEqual(["linked等待中", "flat等待中", "未知会话等待中"]);
    expect([...container.querySelectorAll("h4")].map(textOf)).toEqual(["会话"]);
  });

  it.each([
    { status: "timed_out", expected: "等待超时" },
    { status: "cancelled", expected: "等待已取消" },
    { status: "unrecognized", expected: "结果未知" },
  ])("等待结束 ($status) 但无逐个回执时，不能再把原目标标为等待中", ({ status, expected }) => {
    const { container } = showSession({
      kind: "WaitSessions",
      input: { operations: [{ sessionId: "requested" }] },
      output: { status, operations: [] },
    });
    expect(listRows(container)).toEqual(["requested结果未知"]);
    expect(textOf(section(container, "结果"))).toContain(expected);
    expect(textOf(container)).not.toContain("等待中");
  });

  it("没有逐项记录或输入目标时，仅报告总体等待状态，不臆造会话数或复制清单", () => {
    const { container } = showSession({
      kind: "WaitSessions",
      output: { status: "completed" },
    });
    expect(textOf(container)).toContain("等待结束");
    expect(textOf(section(container, "结果"))).toContain("暂无可展示结果");
    expect(textOf(container)).not.toMatch(/\d 个会话/);
    expect(container.querySelector("ul")).toBeNull();
    expect(container.querySelector("button[aria-label='复制 会话']")).toBeNull();
  });
});

describe("详情的复制反馈", () => {
  it("已点击的复制在内容被替换后才失败，不会把错误状态挂到新内容上", async () => {
    const platform = makePlatform();
    const pending = Promise.withResolvers<void>();
    const write = vi
      .spyOn(platform.service, "writeClipboardText")
      .mockReturnValueOnce(pending.promise);
    const { container, rerender } = render(
      wrap(
        <ToolDetailSection label="结果" value="旧预览">
          旧预览
        </ToolDetailSection>,
        platform.service,
      ),
    );
    await click(buttonByLabel(container, "复制 结果"));
    expect(write.mock.calls).toEqual([["旧预览"]]);

    rerender(
      wrap(
        <ToolDetailSection label="结果" value="新预览">
          新预览
        </ToolDetailSection>,
        platform.service,
      ),
    );
    await act(async () => pending.reject(new Error("原复制请求失败")));
    expect(container.querySelector("[role='status']")).toBeNull();
    await click(buttonByLabel(container, "复制 结果"));
    expect(platform.clipboard).toEqual(["新预览"]);
    expect(buttonByLabel(container, "已复制 结果").title).toBe("已复制");
  });

  it("复制失败可重试，内容变化或变成不可复制时不遗留旧错误或成功标记", async () => {
    const platform = makePlatform();
    const node = (value?: string) =>
      wrap(
        <ToolDetailSection label="来源" {...(value === undefined ? {} : { value })}>
          {value ?? "不可复制的详情"}
        </ToolDetailSection>,
        platform.service,
      );
    const { container, rerender } = render(node("第一版"));
    platform.failClipboard();
    await click(buttonByLabel(container, "复制 来源"));
    expect(container.querySelector("[role='status']")?.textContent).toBe("复制失败，请重试。");
    expect(platform.clipboard).toEqual([]);

    rerender(node("第二版"));
    expect(container.querySelector("[role='status']")).toBeNull();
    await click(buttonByLabel(container, "复制 来源"));
    expect(container.querySelector("[role='status']")?.textContent).toBe("复制失败，请重试。");
    platform.allowClipboard();
    await click(buttonByLabel(container, "复制 来源"));
    expect(container.querySelector("[role='status']")).toBeNull();
    expect(buttonByLabel(container, "已复制 来源").title).toBe("已复制");
    expect(platform.clipboard).toEqual(["第二版"]);

    rerender(node(""));
    await click(buttonByLabel(container, "复制 来源"));
    expect(platform.clipboard).toEqual(["第二版", ""]);
    platform.failClipboard();
    await click(buttonByLabel(container, "已复制 来源"));
    expect(container.querySelector("[role='status']")?.textContent).toBe("复制失败，请重试。");
    expect(buttonByLabel(container, "复制 来源").title).toBe("复制");

    rerender(node());
    expect(textOf(container)).toContain("不可复制的详情");
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("[role='status']")).toBeNull();
  });
});
