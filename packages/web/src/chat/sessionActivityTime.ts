function two(value: number) {
  return String(value).padStart(2, "0");
}

export function formatSessionActivityTime(timestamp: number | undefined, today: Date) {
  if (typeof timestamp !== "number" || timestamp <= 0) return "";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  if (date.toDateString() === today.toDateString()) {
    return `${two(date.getHours())}:${two(date.getMinutes())}`;
  }
  // 按手机本地日历判断昨天，跨年和夏令时切换时也不固定减 24 小时。
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  const monthDay = `${two(date.getMonth() + 1)}/${two(date.getDate())}`;
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : `${date.getFullYear()}/${monthDay}`;
}
