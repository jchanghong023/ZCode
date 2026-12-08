import { useEffect, useState } from "react";
import { logger } from "@/logger.js";
import type { AIReqRecentDiscussion } from "../contract.js";
import { useAIReqDataSource } from "../data-source.js";

type DiscussionList =
  | { state: "loading" }
  | {
      state: "ready";
      entries: AIReqRecentDiscussion[];
      asOf: number;
      refresh?: "failed" | "retrying";
    }
  | { state: "error" };

export function useRecentDiscussions() {
  const { listRecentDiscussions } = useAIReqDataSource();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState(0);
  const [list, setList] = useState<DiscussionList>({ state: "loading" });

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const entries = await listRecentDiscussions();
        if (disposed) return;
        setList({ state: "ready", entries, asOf: Date.now() });
        timer = setTimeout(() => void refresh(), 4000);
      } catch (error) {
        if (!disposed) {
          logger.warn("Recent discussions could not be loaded.", error);
          setList((previous) =>
            previous.state === "ready" ? { ...previous, refresh: "failed" } : { state: "error" },
          );
        }
      }
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [listRecentDiscussions, open, request]);

  return {
    open,
    list,
    onOpenChange(next: boolean) {
      if (next) setList({ state: "loading" });
      setOpen(next);
    },
    retry() {
      setList((previous) =>
        previous.state === "ready" ? { ...previous, refresh: "retrying" } : { state: "loading" },
      );
      setRequest((value) => value + 1);
    },
  };
}
