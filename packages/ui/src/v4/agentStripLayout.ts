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

export function fitAgentPrefix(
  available: number,
  widths: readonly number[],
  more: readonly number[],
  firstMinimum: number,
) {
  const count = visibleAgentCount(available, widths, more);
  // Trim only the priority item's name before falling back to the menu-only layout.
  const compact =
    count === 0 && widths.length > 1 && firstMinimum + more[widths.length - 2]! <= available;
  return { count: compact ? 1 : count, compact };
}
