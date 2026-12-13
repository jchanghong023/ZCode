import type { Locale } from "@zcode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { workDurationParts, workDurationUnitSeparator } from "@/lib/workDuration.js";

/** Desktop 与 Share 共用的工作时长文案，避免同一轮在两个 surface 显示不同单位。 */
export function formatConversationWorkDuration(
  durationMs: number | undefined,
  intl: IntlInstance,
  locale: Locale,
): string | null {
  if (durationMs === undefined) return null;

  // 轮头与完成卡共用取整、单位上限及本地化规则，避免同一耗时显示不一致。
  const separator = workDurationUnitSeparator(locale);
  let label = "";
  for (const { value, unit } of workDurationParts(durationMs, (descriptor) =>
    intl.formatMessage(descriptor),
  )) {
    label += `${label ? " " : ""}${value}${separator}${unit}`;
  }
  return label;
}
