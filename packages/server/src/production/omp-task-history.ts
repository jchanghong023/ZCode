import { isSettledTaskChild, projectTaskChild } from "./native-rows.js";
import type { OmpTranscriptMessage } from "./omp-transcript-tools.js";

export function assignedTaskChildren(details: OmpTranscriptMessage["details"]) {
  type Child = NonNullable<ReturnType<typeof projectTaskChild>> & {
    index: number;
    hasResult?: true;
  };
  const children = new Map<string, Child>();
  const readIndex = (value: unknown, fallback: number) => {
    const index = value && typeof value === "object" && "index" in value ? value.index : undefined;
    return typeof index === "number" && Number.isSafeInteger(index) && index >= 0
      ? index
      : fallback;
  };

  // 混合 Task 的 progress 按原始批次排列；results 只覆盖同 ID 的结果，不把阻塞子代理移到最前。
  if (Array.isArray(details?.progress)) {
    for (const [position, value] of details.progress.entries()) {
      const child = projectTaskChild(value, false);
      if (!child) continue;
      const previous = children.get(child.id);
      if (!previous) {
        children.set(child.id, { ...child, index: readIndex(value, position) });
      } else if (!isSettledTaskChild(previous.status) && isSettledTaskChild(child.status)) {
        previous.status = child.status;
        previous.failureReason = child.failureReason;
        previous.summaryText = child.summaryText ?? previous.summaryText;
      } else {
        previous.summaryText ??= child.summaryText;
      }
      if (previous) {
        previous.taskText ??= child.taskText;
      }
    }
  }
  if (Array.isArray(details?.results)) {
    for (const value of details.results) {
      const child = projectTaskChild(value, true);
      if (!child) continue;
      const previous = children.get(child.id);
      if (previous?.hasResult) continue;
      if (previous) {
        previous.status = child.status;
        previous.failureReason = child.failureReason;
        previous.summaryText = child.summaryText ?? previous.summaryText;
        previous.taskText = child.taskText ?? previous.taskText;
        previous.hasResult = true;
      } else {
        children.set(child.id, {
          ...child,
          index: readIndex(value, Number.MAX_SAFE_INTEGER),
          hasResult: true,
        });
      }
    }
  }
  return [...children.values()].sort((a, b) => a.index - b.index);
}
