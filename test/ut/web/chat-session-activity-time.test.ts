import { expect, it } from "bun:test";
import { formatSessionActivityTime } from "../../../packages/web/src/chat/sessionActivityTime.js";

it("按本地日历显示时间，跨年昨天优先于年份", () => {
  const today = new Date(2026, 0, 1, 8);
  expect(formatSessionActivityTime(+new Date(2026, 0, 1, 0, 4), today)).toBe("00:04");
  expect(formatSessionActivityTime(+new Date(2025, 11, 31, 23, 50), today)).toBe("昨天");
  expect(formatSessionActivityTime(+new Date(2025, 0, 3), today)).toBe("2025/01/03");
  expect(formatSessionActivityTime(+today, new Date(2026, 1, 1))).toBe("01/01");
});

it("跨过本地午夜后，同一活动时间从时分变为昨天", () => {
  const activity = +new Date(2026, 6, 18, 22, 7);
  expect(formatSessionActivityTime(activity, new Date(2026, 6, 18, 23, 59, 59))).toBe("22:07");
  expect(formatSessionActivityTime(activity, new Date(2026, 6, 19))).toBe("昨天");
  expect(formatSessionActivityTime(activity, new Date(2026, 6, 20))).toBe("07/18");
});

it.each([undefined, 0, -1, NaN, Infinity, Number.MAX_VALUE])(
  "缺失或无效时间 %s 不展示",
  (value) => {
    expect(formatSessionActivityTime(value, new Date())).toBe("");
  },
);
