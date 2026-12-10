import { FileCheck2, Pencil } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button.js";
import type { AIReqRequirementOperation } from "../contract.js";

export function AIReqOperationHistory({
  id,
  operations,
  zh,
}: {
  id: string;
  operations: AIReqRequirementOperation[];
  zh: boolean;
}) {
  return (
    <section
      id={id}
      aria-label={zh ? "操作历史" : "Operation history"}
      tabIndex={0}
      className="absolute inset-0 overflow-auto overscroll-contain bg-card px-6 py-5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary lg:px-8"
    >
      <div className="mx-auto max-w-[50rem]">
        <RequirementTimeline operations={operations} zh={zh} />
      </div>
    </section>
  );
}

function RequirementTimeline({
  operations,
  zh,
}: {
  operations: AIReqRequirementOperation[];
  zh: boolean;
}) {
  if (!operations.length)
    return (
      <p className="text-foreground-subtle">
        {zh ? "暂无平台操作记录" : "No platform actions recorded"}
      </p>
    );

  const locale = zh ? "zh-CN" : "en";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "medium", hourCycle: "h23" });
  const days = new Map<string, AIReqRequirementOperation[]>();
  for (const operation of operations) {
    const key = date.format(new Date(operation.occurredAt));
    const group = days.get(key);
    if (group) group.push(operation);
    else days.set(key, [operation]);
  }

  return (
    <div className="space-y-6">
      {[...days].map(([day, entries]) => (
        <section key={day}>
          <h3 className="mb-3 border-b border-border pb-2 text-ui-lg font-semibold">{day}</h3>
          <ol aria-label={day}>
            {entries.map((operation) => (
              <OperationTimelineEntry
                key={operation.id}
                operation={operation}
                time={time}
                zh={zh}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function OperationTimelineEntry({
  operation,
  time,
  zh,
}: {
  operation: AIReqRequirementOperation;
  time: Intl.DateTimeFormat;
  zh: boolean;
}) {
  const finalized = operation.type === "confirmRequirements";
  const Icon = finalized ? FileCheck2 : Pencil;
  const empty = zh ? "空" : "Empty";
  return (
    <li className="group/operation grid grid-cols-[4rem_1.5rem_minmax(0,1fr)] gap-x-2 sm:grid-cols-[4.5rem_1.5rem_minmax(0,1fr)] sm:gap-x-3">
      <time
        dateTime={operation.occurredAt}
        className="pt-0.5 text-ui-caption text-foreground-subtle tabular-nums"
      >
        {time.format(new Date(operation.occurredAt))}
      </time>
      <div
        aria-hidden="true"
        className="relative flex justify-center before:absolute before:top-3 before:bottom-0 before:w-px before:bg-input-border group-last/operation:before:hidden"
      >
        <span
          className={`relative flex size-6 items-center justify-center rounded-full border ${finalized ? "border-primary/35 bg-selected text-primary" : "border-input-border bg-surface text-foreground-subtle"}`}
        >
          <Icon className="size-3.5" />
        </span>
      </div>
      <div className="min-w-0 space-y-2 pb-5 group-last/operation:pb-0">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h4 className="font-semibold">
            {finalized
              ? `${zh ? "需求文档定版" : "Requirement document finalized"} · V${operation.version}`
              : zh
                ? "属性编辑"
                : "Field edit"}
          </h4>
          <span className="wrap-anywhere text-ui-caption text-foreground-subtle">
            {operation.employeeName?.[zh ? "zh" : "en"] ?? (zh ? "姓名未知" : "Name unavailable")}{" "}
            {operation.employeeNumber ?? operation.employeeId}
          </span>
        </div>
        {!finalized && (
          <ul className="space-y-1">
            {operation.changes.map(({ field, label, before, after }) => (
              <li key={field}>
                {isLongChange(before, after) ? (
                  <LongFieldChange
                    label={label}
                    before={before ?? empty}
                    after={after ?? empty}
                    zh={zh}
                  />
                ) : (
                  <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className="min-w-20 wrap-anywhere text-foreground-subtle">{label}</span>
                    <span className="min-w-0 wrap-anywhere whitespace-pre-wrap">
                      {before ?? empty}
                      {" → "}
                      {after ?? empty}
                    </span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function isLongChange(before: string | null, after: string | null) {
  return [before, after].some((value) => value && (value.length > 64 || /[\r\n]/.test(value)));
}

function LongFieldChange({
  label,
  before,
  after,
  zh,
}: {
  label: string;
  before: string;
  after: string;
  zh: boolean;
}) {
  const comparisonId = useId();
  const [expanded, setExpanded] = useState(false);
  const toggleLabel = expanded
    ? zh
      ? "收起全文"
      : "Collapse full text"
    : zh
      ? "展开全文"
      : "Expand full text";
  const valueClass = `wrap-anywhere whitespace-pre-wrap ${expanded ? "" : "line-clamp-2"}`;
  return (
    <div className="space-y-1 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="font-medium">{label}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={zh ? `${toggleLabel}（${label}）` : `${toggleLabel} (${label})`}
          aria-expanded={expanded}
          aria-controls={comparisonId}
          onClick={() => setExpanded((open) => !open)}
        >
          {toggleLabel}
        </Button>
      </div>
      <dl id={comparisonId} className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-ui-caption text-foreground-subtle">{zh ? "修改前" : "Before"}</dt>
          <dd className={valueClass}>{before}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ui-caption text-foreground-subtle">{zh ? "修改后" : "After"}</dt>
          <dd className={valueClass}>{after}</dd>
        </div>
      </dl>
    </div>
  );
}
