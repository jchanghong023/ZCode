import { useEffect, useState, type ReactNode } from "react";
import { Clock3 } from "lucide-react";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import type { AIReqRequirementGroup } from "../contract.js";
import {
  formatProposalDwellTime,
  proposalDwellTime,
  proposalProcessLabel,
} from "./proposalColumns.js";

export function AIReqRequirementDetailsHeader({
  item,
  zh,
  children,
}: {
  item: AIReqRequirementGroup;
  zh: boolean;
  children: ReactNode;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = proposalDwellTime(item, now);
  return (
    <DialogHeader className="shrink-0 gap-3 border-b border-border bg-card px-6 py-4 pr-16 lg:px-8 lg:pr-16">
      <DialogTitle
        className="line-clamp-2 wrap-anywhere text-ui-settings-title! leading-tight font-semibold"
        title={item.title}
      >
        {item.title}
      </DialogTitle>
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-caption text-foreground-subtle">
          <span className="font-mono">{item.id}</span>
          {item.process && (
            <span data-aireq-theme-stage={item.process}>
              {proposalProcessLabel(item.process, zh)}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <Clock3 aria-hidden="true" className="size-3.5" />
            {zh ? "停留时间" : "Time in status"}{" "}
            <strong className="font-semibold tabular-nums text-foreground">
              {elapsed === undefined ? "—" : formatProposalDwellTime(elapsed, zh)}
            </strong>
          </span>
        </div>
        {children}
      </div>
    </DialogHeader>
  );
}
