// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZCodeIntlProvider } from "../../../packages/ui/src/i18n/IntlProvider.js";
import {
  ConversationDraftEmptyState,
  getChatEmptyGreetingMessageId,
  getNextChatEmptyGreetingDelayMs,
  resolveGreetingFontSizePx,
} from "../../../packages/ui/src/v4/ConversationDraftEmptyState.js";
import { render } from "../support/render.js";

function at(hour: number, minute = 0, second = 0, ms = 0): Date {
  return new Date(2026, 0, 15, hour, minute, second, ms);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("getChatEmptyGreetingMessageId", () => {
  it("switches buckets exactly at the boundary hours", () => {
    // last minute of each bucket and first minute of the next
    const boundaries: [number, string, string][] = [
      [5, "chat.empty.greeting.lateNight", "chat.empty.greeting.morningEarly"],
      [9, "chat.empty.greeting.morningEarly", "chat.empty.greeting.morning"],
      [12, "chat.empty.greeting.morning", "chat.empty.greeting.noon"],
      [14, "chat.empty.greeting.noon", "chat.empty.greeting.afternoon"],
      [18, "chat.empty.greeting.afternoon", "chat.empty.greeting.evening"],
      [23, "chat.empty.greeting.evening", "chat.empty.greeting.lateNight"],
    ];
    for (const [hour, before, after] of boundaries) {
      expect(getChatEmptyGreetingMessageId(at(hour - 1, 59, 59)), `before ${hour}`).toBe(before);
      expect(getChatEmptyGreetingMessageId(at(hour, 0, 0)), `at ${hour}`).toBe(after);
    }
    expect(getChatEmptyGreetingMessageId(at(0, 0, 0))).toBe("chat.empty.greeting.lateNight");
  });
});

describe("getNextChatEmptyGreetingDelayMs", () => {
  it("counts down to the next boundary within the same day", () => {
    expect(getNextChatEmptyGreetingDelayMs(at(4, 59, 30))).toBe(30_000);
    expect(getNextChatEmptyGreetingDelayMs(at(8, 0, 0))).toBe(3_600_000);
    expect(getNextChatEmptyGreetingDelayMs(at(13, 30, 0))).toBe(1_800_000);
    expect(getNextChatEmptyGreetingDelayMs(at(22, 15, 0))).toBe(2_700_000);
  });

  it("at an exact boundary counts to the following boundary, not zero", () => {
    expect(getNextChatEmptyGreetingDelayMs(at(5, 0, 0))).toBe(4 * 3_600_000);
    expect(getNextChatEmptyGreetingDelayMs(at(12, 0, 0))).toBe(2 * 3_600_000);
    expect(getNextChatEmptyGreetingDelayMs(at(23, 0, 0))).toBe(6 * 3_600_000);
  });

  it("wraps past midnight to the first boundary of the next day", () => {
    expect(getNextChatEmptyGreetingDelayMs(at(23, 30, 0))).toBe(5.5 * 3_600_000);
    expect(getNextChatEmptyGreetingDelayMs(at(0, 0, 0))).toBe(5 * 3_600_000);
  });

  it("never returns less than 1ms", () => {
    expect(getNextChatEmptyGreetingDelayMs(at(4, 59, 59, 999))).toBe(1);
    expect(getNextChatEmptyGreetingDelayMs(at(8, 59, 59, 500))).toBe(500);
  });
});

describe("resolveGreetingFontSizePx", () => {
  it("always uses the compact 20px size for remote control", () => {
    expect(
      resolveGreetingFontSizePx({
        availableWidthPx: 1000,
        naturalTextWidthPx: 10,
        compactForRemoteControl: true,
      }),
    ).toBe(20);
  });

  it("uses the 30px maximum when the text fits or measurements are unusable", () => {
    expect(resolveGreetingFontSizePx({ availableWidthPx: 300, naturalTextWidthPx: 200 })).toBe(30);
    expect(resolveGreetingFontSizePx({ availableWidthPx: 200, naturalTextWidthPx: 200 })).toBe(30);
    expect(resolveGreetingFontSizePx({ availableWidthPx: 0, naturalTextWidthPx: 200 })).toBe(30);
    expect(resolveGreetingFontSizePx({ availableWidthPx: -5, naturalTextWidthPx: 200 })).toBe(30);
    expect(resolveGreetingFontSizePx({ availableWidthPx: 100, naturalTextWidthPx: 0 })).toBe(30);
    expect(
      resolveGreetingFontSizePx({ availableWidthPx: Number.NaN, naturalTextWidthPx: 200 }),
    ).toBe(30);
    expect(
      resolveGreetingFontSizePx({
        availableWidthPx: 100,
        naturalTextWidthPx: Number.POSITIVE_INFINITY,
      }),
    ).toBe(30);
    expect(
      resolveGreetingFontSizePx({
        availableWidthPx: Number.POSITIVE_INFINITY,
        naturalTextWidthPx: 200,
      }),
    ).toBe(30);
  });

  it("scales down proportionally between the 20px floor and 30px ceiling", () => {
    expect(resolveGreetingFontSizePx({ availableWidthPx: 180, naturalTextWidthPx: 200 })).toBe(27);
    expect(resolveGreetingFontSizePx({ availableWidthPx: 150, naturalTextWidthPx: 200 })).toBe(22);
    // 30 * 0.5 = 15 -> clamped to the 20px floor
    expect(resolveGreetingFontSizePx({ availableWidthPx: 100, naturalTextWidthPx: 200 })).toBe(20);
    expect(resolveGreetingFontSizePx({ availableWidthPx: 10, naturalTextWidthPx: 200 })).toBe(20);
  });
});

describe("ConversationDraftEmptyState", () => {
  function mount(props: { className?: string; compactForRemoteControl?: boolean } = {}) {
    return render(
      <ZCodeIntlProvider>
        <ConversationDraftEmptyState {...props} />
      </ZCodeIntlProvider>,
    );
  }

  it("shows the greeting for the current time bucket, duplicated for measurement", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(10, 0));
    const { container } = mount();
    const greeting = container.querySelector('[data-v4-draft-greeting="true"]')!;
    expect(greeting.textContent).toContain("上午好呀，有什么想让我帮忙的吗");
    expect(greeting.querySelectorAll("span span")).toHaveLength(1);
    expect(container.querySelector("img[data-v4-draft-logo]")).toBeTruthy();
    expect(container.querySelector("svg")).toBeTruthy();
  });

  it("switches the greeting when the boundary timer fires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(11, 59));
    const { container } = mount();
    expect(container.textContent).toContain("上午好呀");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(container.textContent).toContain("中午好呀，要不要先休息一下");
  });

  it("uses the fixed compact title style in remote-control mode", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(20, 0));
    const { container } = mount({ compactForRemoteControl: true });
    const greeting = container.querySelector('[data-v4-draft-greeting="true"]')!;
    expect(greeting.className).toContain("text-xl/[1.2]");
    expect(greeting.className).not.toContain("--v4-draft-greeting-font-size");
    expect(greeting.textContent).toContain("晚上好呀，今天辛苦啦");
  });

  it("uses the measured font-size variable and accepts a custom className by default", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(3, 0));
    const { container } = mount({ className: "my-extra" });
    const greeting = container.querySelector('[data-v4-draft-greeting="true"]')!;
    expect(greeting.className).toContain(
      "text-[length:var(--v4-draft-greeting-font-size,30px)]/[1.2]",
    );
    expect(container.firstElementChild!.className).toContain("my-extra");
    expect(greeting.textContent).toContain("夜深啦，别忘了照顾好自己哦");
  });
});
