import { formatProposalDwellTime } from "./proposalColumns.js";

export function AIReqProposalDwell({
  elapsed,
  longest,
  zh,
}: {
  elapsed: number | undefined;
  longest: boolean;
  zh: boolean;
}) {
  return (
    <span
      data-longest-stay={longest ? "" : undefined}
      className={longest ? "font-bold tabular-nums text-primary" : "tabular-nums"}
      title={
        longest
          ? zh
            ? "当前结果中未完成需求的最长停留时间"
            : "Longest in current status among matching open IRs"
          : zh
            ? "从进入当前进展起算"
            : "Elapsed time in the current status"
      }
    >
      <span className="sr-only">
        {zh ? "停留时间 " : "Time in status "}
        {longest && (zh ? "（最长）" : "(longest) ")}
      </span>
      {elapsed === undefined ? "—" : formatProposalDwellTime(elapsed, zh)}
    </span>
  );
}
