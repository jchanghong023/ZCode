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
  | { state: "error"; retrying?: boolean };

const refreshIntervalMs = 4_000;
const maxRetryIntervalMs = 30_000;

export function useRecentDiscussions() {
  const { listRecentDiscussions } = useAIReqDataSource();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState(0);
  const [list, setList] = useState<DiscussionList>({ state: "loading" });

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = refreshIntervalMs;
    async function refresh(retrying = false) {
      if (retrying) {
        setList((previous) =>
          previous.state === "ready"
            ? { ...previous, refresh: "retrying" }
            : { state: "error", retrying: true },
        );
      }
      try {
        const entries = await listRecentDiscussions();
        if (disposed) return;
        setList({ state: "ready", entries, asOf: Date.now() });
        retryDelay = refreshIntervalMs;
        timer = setTimeout(() => void refresh(), refreshIntervalMs);
      } catch (error) {
        if (!disposed) {
          logger.warn("Recent discussions could not be loaded.", error);
          setList((previous) =>
            previous.state === "ready" ? { ...previous, refresh: "failed" } : { state: "error" },
          );
          // 只补读摘要；成功恢复正常间隔，关闭菜单或手动重试都会取消旧计时器。
          timer = setTimeout(() => void refresh(true), retryDelay);
          retryDelay = Math.min(retryDelay * 2, maxRetryIntervalMs);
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
      if (list.state === "ready" && list.refresh === "failed")
        setList({ ...list, refresh: "retrying" });
      else if (list.state === "error" && !list.retrying)
        setList({ state: "error", retrying: true });
      else return;
      setRequest((value) => value + 1);
    },
  };
}
