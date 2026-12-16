export function orderAgents<T extends { id: string; status: string }>(
  agents: readonly T[],
  selected: string | null,
) {
  const rank = (a: T) => (a.id === selected ? 0 : a.status === "running" ? 1 : 2);
  return [...agents].sort((a, b) => rank(a) - rank(b));
}

// widths 包含前置间距。计数从两位变成一位时，末尾按钮也会变窄。
export function visibleAgentCount(
  available: number,
  widths: readonly number[],
  more: readonly number[],
) {
  let used = 0;
  let count = 0;
  for (const [index, width] of widths.entries()) {
    used += width;
    if (used > available) break;
    const remaining = widths.length - index - 1;
    if (used + (remaining ? more[remaining - 1]! : 0) <= available) count = index + 1;
  }
  return count;
}
